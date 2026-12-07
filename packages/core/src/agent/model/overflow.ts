/**
 * Recognizes a context-window overflow in a provider failure. Providers say
 * it in as many ways as there are providers, and a gateway forwards their
 * words; the patterns below are the ones seen in the wild (ported from the
 * pi agent harness, which collected them across twenty providers), plus the
 * HTTP 413 some of them answer with instead of a message. An HTTP 429 is a
 * rate limit whatever the text says.
 *
 * The runner reacts to an overflow differently from any other provider
 * failure: the request was too big, so a smaller request can still succeed,
 * where a 5xx or a rate limit needs only time.
 */

const OVERFLOW_PATTERNS: readonly RegExp[] = [
  /prompt is too long/i, // Anthropic
  /request_too_large/i, // Anthropic (HTTP 413)
  /exceed context limit/i, // Anthropic: input plus max_tokens over the window, the input alone fits
  /input is too long for requested model/i, // Amazon Bedrock
  /exceeds the context window/i, // OpenAI
  /exceeds (?:the )?(?:model'?s )?maximum context length(?: of [\d,]+ tokens?|\s*\([\d,]+\))/i, // OpenAI-compatible proxies
  /input token count.*exceeds the maximum/i, // Google
  /maximum prompt length is \d+/i, // xAI
  /reduce the length of the messages/i, // Groq
  /maximum context length is \d+ tokens/i, // OpenRouter
  /exceeds (?:the )?maximum allowed input length of [\d,]+ tokens?/i, // OpenRouter/Poolside
  /input \(\d+ tokens\) is longer than the model'?s context length \(\d+ tokens\)/i, // Together AI
  /exceeds the limit of \d+/i, // GitHub Copilot
  /exceeds the available context size/i, // llama.cpp
  /greater than the context length/i, // LM Studio
  /context window exceeds limit/i, // MiniMax
  /exceeded model token limit/i, // Kimi
  /too large for model with \d+ maximum context length/i, // Mistral
  /prompt has [\d,]+ tokens?, but the configured context size is [\d,]+ tokens?/i, // DS4
  /model_context_window_exceeded/i, // z.ai
  /prompt too long; exceeded (?:max )?context length/i, // Ollama
  /range of input length should be/i, // DashScope / Qwen
  /context[_ ]length[_ ]exceeded/i, // generic
  /too many tokens/i, // generic
  /token limit exceeded/i, // generic
];

/** Failures that mention tokens without being an overflow: throttling and its cousins. */
const NON_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /throttl/i, // a status-less wrapper or streamed text that names a throttle; a 429 status is vetoed before these run
  /service unavailable/i,
  /rate limit/i,
  /too many requests/i,
];

/** Longest cause chain walked; a wrapped error rarely nests deeper. */
const MAX_CAUSE_DEPTH = 8;

/**
 * Whether a provider failure says the request exceeded the model's context
 * window. Reads the message, the HTTP status, and the raw response body of
 * the error and of everything it wraps (`cause`, or the last attempt of a
 * spent retry chain), so a gateway or retry wrapper does not hide the
 * provider's words. An HTTP 429 anywhere in that chain rules an overflow out:
 * Bedrock's Converse API answers a throttle with a 429 whose message is only
 * "Too many tokens, please wait before trying again.", the exception name
 * being in a header, and a retry wrapper repeats that message in its own.
 */
export function isContextOverflow(error: unknown): boolean {
  const chain = causeChain(error);
  if (chain.some((link) => statusOf(link) === 429)) return false;
  return chain.some(describesOverflow);
}

/** The error and what it wraps, outermost first, up to `MAX_CAUSE_DEPTH` objects. */
function causeChain(error: unknown): object[] {
  const chain: object[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && typeof current === 'object' && current !== null; depth += 1) {
    chain.push(current);
    const wrapper = current as { cause?: unknown; lastError?: unknown };
    current = wrapper.cause ?? wrapper.lastError;
  }
  return chain;
}

/** The HTTP status an error carries, as `statusCode` (AI SDK) or `status`. */
function statusOf(error: object): unknown {
  const record = error as { statusCode?: unknown; status?: unknown };
  return record.statusCode ?? record.status;
}

/**
 * One error object, read on its own. HTTP 413 is an overflow whatever the
 * text says, unless a 429 elsewhere in the chain has already ruled it out.
 * A text field counts when it matches an overflow pattern and no throttling
 * pattern; the veto is per field, so a wrapper's "rate limit" message cannot
 * hide the provider's "prompt is too long" in the body.
 */
function describesOverflow(error: object): boolean {
  if (statusOf(error) === 413) return true;
  const record = error as { message?: unknown; responseBody?: unknown };
  return [record.message, record.responseBody].some(
    (text) =>
      typeof text === 'string' &&
      OVERFLOW_PATTERNS.some((pattern) => pattern.test(text)) &&
      !NON_OVERFLOW_PATTERNS.some((pattern) => pattern.test(text)),
  );
}
