/**
 * What a judgment request says about the caller's response schema when a
 * registered secret value sits in one of its descriptions: `agent.extract`
 * sends the shape of its schema, and the descriptions in it are masked like
 * the prompt, on the built-in model and on a custom executor's `answer`.
 */

import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineEngine } from '@e2e-dev/core/lib/engine/index';
import { createEngineSession } from '@e2e-dev/core/lib/engine/session';
import { Deadline } from '@e2e-dev/core/lib/internal/time';
import { AttemptBudget } from '@e2e-dev/core/lib/run/budget';
import { createFixtures } from '@e2e-dev/core/lib/run/fixtures';
import { releaseSessionLedger } from '@e2e-dev/core/lib/run/secrecy';
import { StepRecorder } from '@e2e-dev/core/lib/run/steps';
import { WorkerModels } from '@e2e-dev/core/lib/run/worker-models';
import type { ExecutorQuestion, StepExecutor } from '@e2e-dev/core/lib/agent/executor';
import { resolveConfig } from '../../src/config/resolve-run.ts';
import { extracted, fakeCalls, installFakeModel } from '../helpers/fake-model.ts';
import { snapshot } from '../helpers/snapshot.ts';

// Random whole, with no fixed part: no variable of the shell that runs the tests can hold it.
const VALUE = randomUUID();
const MARKER = '<secret:sample>';

/** One `agent.extract` with `schema` on an agents entry, with `VALUE` registered as the secret `sample`. */
async function extract(agent: Record<string, unknown>, schema: z.ZodType): Promise<{ readonly value?: unknown; readonly code?: string; readonly message?: string }> {
  const engine = defineEngine({ name: 'fake', version: '1', spiVersion: 1, platform: 'custom', observe: async () => snapshot([{ ref: { id: 'n', revision: '' }, role: 'text', text: 'Order 42' }]) });
  const config = resolveConfig({
    targets: [{ name: 'fake', engine }],
    cache: 'off',
    secrets: { sample: VALUE },
    agents: { default: agent },
  }, { projectRoot: process.cwd(), env: {} });
  const signal = new AbortController().signal;
  const steps = new StepRecorder('attempt');
  const session = createEngineSession({ engine, targetName: 'fake' });
  const { fixtures } = createFixtures({
    config,
    target: config.targets[0]!,
    session,
    contextOwner: { kind: 'none' },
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
  });
  try {
    return await fixtures.agent.extract('the order number', { schema }).then(
      (value) => ({ value }),
      (error: Error & { code?: string }) => ({ ...(error.code === undefined ? {} : { code: error.code }), message: error.message }),
    );
  } finally {
    // The registration lives in a ledger the process shares: left in place, `VALUE` would be masked in every later test.
    releaseSessionLedger(session);
  }
}

const described = z.object({ order: z.string().describe(`The order number, as shown next to ${VALUE}`) });

describe('a description in an extract schema', () => {
  it('reaches the built-in model masked, and the value comes back', async () => {
    const model = installFakeModel(() => extracted({ order: '42' }));

    const result = await extract({ model }, described);

    const sent = JSON.stringify(fakeCalls[0]?.schema);
    expect(sent).not.toContain(VALUE);
    expect(sent).toContain(`"description":"The order number, as shown next to ${MARKER}"`);
    expect(fakeCalls[0]?.prompt).not.toContain(VALUE);
    expect(result).toEqual({ value: { order: '42' } });
  });

  it('reaches a custom executor\'s answer masked, and the value comes back', async () => {
    const questions: ExecutorQuestion[] = [];
    const executor: StepExecutor = {
      name: 'answers',
      runStep: async () => ({ status: 'passed', summary: 'done' }),
      answer: async (question) => {
        questions.push(question);
        return { text: JSON.stringify({ found: true, value: { order: '42' }, missing: null }) };
      },
    };

    const result = await extract({ executor }, described);

    expect(questions).toHaveLength(1);
    expect(questions[0]!.prompt).not.toContain(VALUE);
    expect(questions[0]!.prompt).toContain(`"description":"The order number, as shown next to ${MARKER}"`);
    expect(result).toEqual({ value: { order: '42' } });
  });
});
