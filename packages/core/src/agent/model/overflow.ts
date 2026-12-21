const OVERFLOW_PATTERNS: readonly RegExp[] = [
  /prompt is too long/i,
  /request_too_large/i,
  /exceed context limit/i,
  /input is too long for requested model/i,
  /exceeds the context window/i,
  /exceeds (?:the )?(?:model'?s )?maximum context length(?: of [\d,]+ tokens?|\s*\([\d,]+\))/i,
  /input token count.*exceeds the maximum/i,
  /maximum prompt length is \d+/i,
  /reduce the length of the messages/i,
  /maximum context length is \d+ tokens/i,
  /exceeds (?:the )?maximum allowed input length of [\d,]+ tokens?/i,
  /input \(\d+ tokens\) is longer than the model'?s context length \(\d+ tokens\)/i,
  /exceeds the limit of \d+/i,
  /exceeds the available context size/i,
  /greater than the context length/i,
  /context window exceeds limit/i,
  /exceeded model token limit/i,
  /too large for model with \d+ maximum context length/i,
  /prompt has [\d,]+ tokens?, but the configured context size is [\d,]+ tokens?/i,
  /model_context_window_exceeded/i,
  /prompt too long; exceeded (?:max )?context length/i,
  /range of input length should be/i,
  /context[_ ]length[_ ]exceeded/i,
  /too many tokens/i,
  /token limit exceeded/i,
];

const NON_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /throttl/i,
  /service unavailable/i,
  /rate limit/i,
  /too many requests/i,
];

const MAX_CAUSE_DEPTH = 8;

export function isContextOverflow(error: unknown): boolean {
  const chain = causeChain(error);
  if (chain.some((link) => statusOf(link) === 429)) return false;
  return chain.some(describesOverflow);
}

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

function statusOf(error: object): unknown {
  const record = error as { statusCode?: unknown; status?: unknown };
  return record.statusCode ?? record.status;
}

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
