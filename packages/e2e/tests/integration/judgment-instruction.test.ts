/**
 * `agent.assert`, `agent.waitFor` and `agent.extract` refuse an instruction
 * that is not a string or holds only whitespace before the judge is asked
 * anything, and pass every other one on as written.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extracted, fakeCalls, installFakeModel, judgment } from '../helpers/fake-model.ts';
import { startFixtureApp, type FixtureApp } from '../helpers/fixture-app.ts';
import { resultByTitle, runProject, type FixtureProject, type RunOutcome } from '../helpers/run-project.ts';

const SCHEMA = `{ '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value }) } }`;

const CALLS = {
  'agent.assert': (instruction: string) => `agent.assert(${instruction})`,
  'agent.waitFor': (instruction: string) => `agent.waitFor(${instruction}, { interval: 100 })`,
  'agent.extract': (instruction: string) => `agent.extract(${instruction}, { schema: ${SCHEMA} })`,
} as const;

const INVALID = [
  ['empty', `''`],
  ['blank', `'  \\n\\t '`],
  ['undefined', 'undefined'],
  ['a number', '5'],
] as const;

// A secret written decomposed: NFC would compose it into text the ledger no longer matches.
const SECRET = 'synthetic-probe-cafe\u0301-777';
const LONG = 'x'.repeat(9_000);

const INVALID_CASES = Object.entries(CALLS).flatMap(([api, call]) =>
  INVALID.map(([label, source]) => ({ api, title: `${api} refuses ${label}`, body: `await ${call(source)};` })),
);

const VALID_CASES = Object.entries(CALLS).flatMap(([api, call]) => [
  { title: `${api} keeps a decomposed secret out of the model input`, body: `await ${call(`'look for ' + ${JSON.stringify(SECRET)}`)};` },
  { title: `${api} takes an instruction over 8 KiB`, body: `await ${call(`'x'.repeat(${LONG.length})`)};` },
]);

const SUITE = `import { test } from 'e2e';

${[...INVALID_CASES, ...VALID_CASES].map(
  ({ title, body }) => `test(${JSON.stringify(title)}, async ({ app, agent }) => {
  await app.open();
  ${body}
});`,
).join('\n\n')}
`;

describe('judgment instructions', () => {
  let app: FixtureApp;
  let outcome: RunOutcome;
  let project: FixtureProject;

  beforeAll(async () => {
    app = await startFixtureApp();
    const judge = installFakeModel(
      (call) => (call.schemaName === 'agent-judgment-2' ? judgment(true, 'the observation supports it') : extracted({ counter: '0' })),
      { modelId: 'judge' },
    );
    const result = await runProject(
      { 'tests/instruction.e2e.ts': SUITE },
      {
        appUrl: app.url,
        config: { tests: 'tests/**/*.e2e.ts', agents: { default: { model: judge, judge } }, secrets: { probe: SECRET } },
      },
    );
    outcome = result.outcome;
    project = result.project;
  }, 120_000);

  afterAll(async () => {
    project?.cleanup();
    await app?.close();
  });

  it.each(INVALID_CASES)('$title before any model call', ({ api, title }) => {
    const result = resultByTitle(outcome, title);
    expect(result.status).toBe('failed');
    const error = result.attempts.at(-1)!.error!;
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.message).toContain(`${api} requires a non-empty instruction`);
  });

  it('asks the model only for the valid instructions, as written and redacted', () => {
    for (const { title } of VALID_CASES) {
      expect(resultByTitle(outcome, title).status).toBe('passed');
    }
    expect(fakeCalls.map((call) => call.instruction).toSorted()).toStrictEqual(
      ['look for <secret:probe>', 'look for <secret:probe>', 'look for <secret:probe>', LONG, LONG, LONG].toSorted(),
    );
  });

  it('keeps a decomposed secret out of the model input and the report', () => {
    const report = readFileSync(path.join(project.dir, '.e2e', 'report.json'), 'utf8');
    for (const text of [JSON.stringify(fakeCalls), report]) {
      for (const value of [SECRET, SECRET.normalize('NFC')]) {
        expect(text).not.toContain(value);
      }
    }
  });
});
