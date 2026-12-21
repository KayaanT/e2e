import { AgentError, type ExecutorAttempt } from 'e2e';
import { ConfigurationError } from 'e2e/engine';
import type { ServedTool } from './mcp.ts';
import { startSession, type AcpSession, type AgentLaunch } from './session.ts';
import { message, untilAborted } from './turns.ts';

export interface HeldSession {
  introduced: boolean;
  cancel(): void;
  close(): void;
  readonly closed: boolean;
  started(signal: AbortSignal): Promise<AcpSession>;
}

export interface HoldSpec {
  readonly launch: () => Promise<AgentLaunch>;
  readonly tools: readonly ServedTool[];
  readonly attempt: ExecutorAttempt;
  readonly signal: AbortSignal;
  readonly ownTool: (title: string) => void;
  readonly registerLogin: () => void;
}

export function holdSession(spec: HoldSpec): HeldSession {
  const { attempt } = spec;
  let session: AcpSession | undefined;
  let closed = false;
  const starting = spec
    .launch()
    .then((how) => startSession(how, spec.tools, AbortSignal.any([attempt.signal, spec.signal]), spec.ownTool))
    .then((started) => {
      session = started;
      if (closed) started.close();
      return started;
    });
  starting.catch(() => undefined);
  const held: HeldSession = {
    introduced: false,
    cancel: () => session?.cancel(),
    get closed() {
      return closed;
    },
    close() {
      if (closed) return;
      closed = true;
      attempt.signal.removeEventListener('abort', held.close);
      session?.close();
    },
    async started(signal) {
      try {
        return await untilAborted(starting, signal).finally(spec.registerLogin);
      } catch (error) {
        held.close();
        signal.throwIfAborted();
        if (error instanceof ConfigurationError) throw error;
        throw new AgentError('MODEL_PROVIDER_FAILED', `The ACP agent did not start: ${message(error)}`, { cause: error });
      }
    },
  };
  attempt.signal.addEventListener('abort', held.close, { once: true });
  return held;
}
