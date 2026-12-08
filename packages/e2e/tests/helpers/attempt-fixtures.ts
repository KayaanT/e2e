/**
 * The fixtures of one attempt over an in-memory engine: the real fixture
 * graph (`createFixtures`) with no runner process and no model provider, for
 * unit tests of what a test body receives.
 */

import type { EngineHandle } from '@e2e-dev/core/lib/engine/index';
import { createEngineSession } from '@e2e-dev/core/lib/engine/session';
import { Deadline } from '@e2e-dev/core/lib/internal/time';
import { AttemptBudget } from '@e2e-dev/core/lib/run/budget';
import { createFixtures, type AttemptFixtures } from '@e2e-dev/core/lib/run/fixtures';
import { StepRecorder } from '@e2e-dev/core/lib/run/steps';
import { WorkerModels } from '@e2e-dev/core/lib/run/worker-models';
import type { TargetApp } from '@e2e-dev/core/lib/types';
import { resolveConfig } from '../../src/config/resolve-run.ts';
import type { E2EConfig } from '../../src/run-types.ts';

/** The target name every attempt of this helper runs on. */
export const ATTEMPT_TARGET = 'fake';

export interface AttemptFixturesOptions {
  /** Config beside the one target, such as `agents` or `credentials`. */
  readonly config?: Partial<E2EConfig>;
  /** The target's app; without one `app.open()` has nowhere to go. */
  readonly app?: TargetApp;
  /** The attempt's signal, for a test that ends the attempt itself. */
  readonly signal?: AbortSignal;
}

export function attemptFixtures(engine: EngineHandle, options: AttemptFixturesOptions = {}): { fixtures: AttemptFixtures['fixtures']; steps: StepRecorder; config: ReturnType<typeof resolveConfig> } {
  const target = { name: ATTEMPT_TARGET, engine, ...(options.app === undefined ? {} : { app: options.app }) };
  const config = resolveConfig({ targets: [target], cache: 'off', ...options.config }, { projectRoot: process.cwd(), env: {} });
  const signal = options.signal ?? new AbortController().signal;
  const steps = new StepRecorder('attempt');
  const { fixtures } = createFixtures({
    config,
    target: config.targets[0]!,
    session: createEngineSession({ engine, targetName: ATTEMPT_TARGET }),
    steps,
    budget: new AttemptBudget(signal, new Deadline(10_000)),
    runId: 'run',
    attemptId: 'attempt',
    attempt: { testId: 'test', attemptId: 'attempt', titlePath: [], index: 0, signal, memory: new Map() },
    artifacts: { dir: '/tmp', register: () => 'artifact', link: () => 'artifact' },
    priorSteps: () => steps.completed(),
    agentContext: undefined,
    saveSession: undefined,
    models: new WorkerModels(() => {}),
    contextOwner: { kind: 'none' },
  });
  return { fixtures, steps, config };
}
