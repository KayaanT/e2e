import { randomUUID } from 'node:crypto';
import { AgentError, type ExecutorAnswer, type ExecutorQuestion } from 'e2e';
import { redactProviderKeys } from 'e2e/agent';
import { ConfigurationError } from 'e2e/engine';
import { holdSession, type HeldSession } from './held.ts';
import type { AgentLaunch } from './session.ts';
import { encodeImage, message, turnUsage, untilAborted } from './turns.ts';

const RULES = `This conversation answers questions about the screens of a real application under an end-to-end test, one question per message.
Each message stands alone: answer from the evidence in that message only, never from an earlier one.
You have no tools and need none. Reply with exactly the JSON value the message asks for and nothing else.`;

const SESSION_BYTES = 400_000;
interface Judging {
  held: HeldSession | undefined;
  sent: number;
  asking: boolean;
  last: Promise<unknown>;
}

export function createAnswer(launch: () => Promise<AgentLaunch>, registerLogin: () => void): (question: ExecutorQuestion) => Promise<ExecutorAnswer> {
  const memoryKey = `@e2e-dev/acp.judgment.${randomUUID()}`;
  return (question) => {
    const judging = judgingOf(question.attempt.memory, memoryKey);
    const answer = judging.last.then(() => {
      question.signal.throwIfAborted();
      return ask(judging, hold(judging, question, launch, registerLogin), question, registerLogin);
    });
    judging.last = answer.catch(() => undefined);
    return answer;
  };
}

function judgingOf(memory: Map<string, unknown>, key: string): Judging {
  const existing = memory.get(key) as Judging | undefined;
  if (existing !== undefined) return existing;
  const judging: Judging = { held: undefined, sent: 0, asking: false, last: Promise.resolve() };
  memory.set(key, judging);
  return judging;
}

function hold(judging: Judging, question: ExecutorQuestion, launch: () => Promise<AgentLaunch>, registerLogin: () => void): HeldSession {
  if (judging.held !== undefined && !judging.held.closed) return judging.held;
  const held = holdSession({
    launch,
    registerLogin,
    tools: [],
    attempt: question.attempt,
    signal: question.signal,
    ownTool: () => (judging.asking ? held.cancel() : held.close()),
  });
  judging.held = held;
  judging.sent = 0;
  return held;
}

async function ask(judging: Judging, held: HeldSession, question: ExecutorQuestion, registerLogin: () => void): Promise<ExecutorAnswer> {
  const { signal, images } = question;
  const session = await held.started(signal);
  if (images.length > 0 && !session.acceptsImages) {
    throw new ConfigurationError('UNSUPPORTED_CAPABILITY', 'the ACP agent takes no images in a prompt, so it cannot answer from a screenshot: pass vision: false');
  }
  const text = redactProviderKeys([held.introduced ? undefined : RULES, question.system, question.prompt].filter((part) => part !== undefined).join('\n\n'));
  held.introduced = true;
  const encoded = images.map(encodeImage);
  judging.asking = true;
  try {
    const report = await untilAborted(session.prompt(text, encoded), signal).finally(registerLogin);
    if (report.ran.length > 0) {
      throw new AgentError('POLICY_DENIED', `The agent ran a tool of its own while answering (${report.ran.join(', ')}); a judgment reads only what the runner sent.`);
    }
    if (report.stopReason === 'refusal') throw new AgentError('MODEL_REFUSED', 'The ACP agent refused to answer the question');
    judging.sent += Buffer.byteLength(text) + encoded.reduce((total, image) => total + image.data.length, 0);
    if (judging.sent > SESSION_BYTES) held.close();
    return { ...turnUsage(session, report), text: redactProviderKeys(report.text) };
  } catch (error) {
    held.close();
    signal.throwIfAborted();
    if (error instanceof AgentError) throw error;
    throw new AgentError('MODEL_PROVIDER_FAILED', `The ACP agent session failed: ${message(error)}`, { cause: error });
  } finally {
    judging.asking = false;
  }
}
