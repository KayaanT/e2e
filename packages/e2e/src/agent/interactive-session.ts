import { AsyncLocalStorage } from 'node:async_hooks';
import { createActionSession } from '@e2e-dev/core/lib/agent/action-session';
import { resolveTimeout } from '@e2e-dev/core/lib/agent/call-options';
import { AgentError } from '@e2e-dev/core/lib/agent/error';
import type { AgentContext } from '@e2e-dev/core/lib/agent/invocation';
import { ConfigurationError } from '@e2e-dev/core/lib/internal/errors';
import { abortError, cancelledError, Deadline, withAbort } from '@e2e-dev/core/lib/internal/time';
import { LocatorEngine } from '@e2e-dev/core/lib/locator/engine';
import type { AgentParams } from '@e2e-dev/core/lib/types';

export interface InteractiveSessionWiring {
  readonly runId: string;
  readonly attemptId: string;
  readonly deadline: Deadline;
  readonly reopenHint?: string | undefined;
  readonly onWork?: ((work: Promise<unknown>) => void) | undefined;
}

export function openInteractiveSession(
  runtime: AgentContext,
  params: AgentParams | undefined,
  timeout: number,
  wiring: InteractiveSessionWiring = {
    runId: 'session',
    attemptId: 'session',
    deadline: new Deadline(Number.POSITIVE_INFINITY),
  },
) {
  if (runtime.cache !== undefined && runtime.cache.strict !== false) {
    throw new AgentError('REPLAY_MISSING', 'Interactive sessions run live commands and cannot run with cache.strict');
  }
  const reopenHint = wiring.reopenHint ?? 'open a new session';
  const timeoutMs = resolveTimeout(timeout, runtime.config.timeout);
  runtime.steps.limitHistory();

  const callScope = new AsyncLocalStorage<AbortSignal>();
  const ttl = new AbortController();
  const lifetime = AbortSignal.any([runtime.engine.signal, ttl.signal]);
  const budget = {
    get signal(): AbortSignal {
      return callScope.getStore() ?? lifetime;
    },
    get deadline(): Deadline {
      return wiring.deadline;
    },
  };
  const locator = LocatorEngine.create({
    session: runtime.engine.session,
    budget,
    runId: wiring.runId,
    attemptId: wiring.attemptId,
    actionTimeout: runtime.engine.actionTimeout,
    assertionTimeout: runtime.engine.assertionTimeout,
    recordEvent: (event) => runtime.steps.recordEvent(event),
    redact: (text) => runtime.steps.redactText(text),
  });

  const { context, accounting, feed } = createActionSession(
    { ...runtime, engine: locator },
    { params, timeoutMs, callSignal: () => budget.signal },
  );
  const { metrics } = accounting;
  const timer = setTimeout(() => {
    const expired = new AgentError('STEP_TIMEOUT', `session exceeded its ${timeoutMs} ms timeout`);
    ttl.abort(expired);
    accounting.fatalize(expired);
  }, Math.max(1, accounting.remainingMs()));

  let idle = Promise.resolve();
  let closing: Promise<void> | undefined;

  const run = <T>(name: string, body: (signal: AbortSignal) => Promise<T>, requestSignal?: AbortSignal): Promise<T> => {
    if (closing !== undefined) {
      return Promise.reject(new ConfigurationError('NO_SESSION', `the session ended before this call ran; ${reopenHint}`));
    }
    if (requestSignal?.aborted === true) {
      return Promise.reject(abortError(requestSignal, cancelledError));
    }
    const activeSignal = requestSignal === undefined ? lifetime : AbortSignal.any([lifetime, requestSignal]);
    const command = idle.then(() => {
      if (closing !== undefined) throw new ConfigurationError('NO_SESSION', `the session ended before this call ran; ${reopenHint}`);
      if (requestSignal?.aborted === true) throw abortError(requestSignal, cancelledError);
      accounting.checkpoint();
      return runtime.steps.run('agent', 'session', name, async () => {
        const before = metrics.actionSteps;
        feed.resetReport();
        try {
          return await withAbort(() => callScope.run(activeSignal, () => body(activeSignal)), lifetime, cancelledError);
        } finally {
          runtime.steps.attachAgentDetails({
            metrics: { ...metrics, actionSteps: metrics.actionSteps - before },
            ...(feed.latest === undefined ? {} : { observationRevision: feed.latest.revision }),
            ...feed.reportDetails(),
          });
        }
      });
    });
    idle = command.then(() => undefined, () => undefined);
    wiring.onWork?.(idle);
    return withAbort(() => command, activeSignal, cancelledError);
  };

  return {
    context,
    locator,
    signal: lifetime,
    run,
    close(): Promise<void> {
      closing ??= idle.then(() => {
        clearTimeout(timer);
        accounting.close();
        callScope.disable();
      });
      return closing;
    },
  };
}
