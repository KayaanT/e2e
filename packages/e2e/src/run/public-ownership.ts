import { processAttempt } from '../expect/attempt.ts';
import { ConfigurationError, InfrastructureError } from '@e2e-dev/core/lib/internal/errors';
import { realmSlot } from '@e2e-dev/core/lib/internal/realm-slot';
import { onBun } from '../internal/runtime.ts';
import { processSuiteHook } from '../internal/test-timeout.ts';

const suiteOwner = realmSlot<object>('e2e.public-runner.owners.v2');

export function refuseBun(): void {
  if (onBun) throw new InfrastructureError('NODE_UNSUPPORTED', 'e2e/runner needs Node.js: on Bun, run tests with the e2e CLI');
}

export function reserveSuiteRun(): () => void {
  refuseBun();
  if (suiteOwner.get(globalThis) !== undefined) throw new ConfigurationError('RUNNER_BUSY', 'a public run is already in progress; await it before starting another');
  if (processAttempt() !== undefined) throw new ConfigurationError('RUNNER_BUSY', 'an attempt is still running; await it before starting a suite');
  if (processSuiteHook() !== undefined) throw new ConfigurationError('RUNNER_BUSY', 'a suite hook is still running; await it before starting a suite');
  const owner = {};
  suiteOwner.set(globalThis, owner);
  return () => { if (suiteOwner.get(globalThis) === owner) suiteOwner.delete(globalThis); };
}
