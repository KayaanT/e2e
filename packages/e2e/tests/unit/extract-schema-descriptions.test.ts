import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineEngine } from '@e2e-dev/core/lib/engine/index';
import { releaseSessionLedger } from '@e2e-dev/core/lib/run/secrecy';
import type { ExecutorQuestion, StepExecutor } from '@e2e-dev/core/lib/agent/executor';
import { attemptFixtures } from '../helpers/attempt-fixtures.ts';
import { extracted, fakeCalls, installFakeModel } from '../helpers/fake-model.ts';
import { snapshot } from '../helpers/snapshot.ts';
import { startWith } from '../helpers/fake-engine.ts';

const VALUE = randomUUID();
const MARKER = '<secret:sample>';

async function extract(agent: Record<string, unknown>, schema: z.ZodType): Promise<{ readonly value?: unknown; readonly code?: string; readonly message?: string }> {
  const engine = defineEngine({ name: 'fake', version: '1', platform: 'custom', start: startWith({ observe: async () => snapshot([{ ref: { id: 'n', revision: '' }, role: 'text', text: 'Order 42' }]) }) });
  const { fixtures, session } = await attemptFixtures(engine, { config: { secrets: { sample: VALUE }, agents: { default: agent } } });
  try {
    return await fixtures.agent.extract('the order number', { schema }).then(
      (value) => ({ value }),
      (error: Error & { code?: string }) => ({ ...(error.code === undefined ? {} : { code: error.code }), message: error.message }),
    );
  } finally {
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
