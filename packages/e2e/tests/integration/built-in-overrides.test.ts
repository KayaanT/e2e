/** `test.extend()` fixtures named like a built-in extend it: user code gets the override, with the scope the override declares. */

import { describe, expect, it } from 'vitest';
import { createFakeEngine } from '../helpers/fake-engine.ts';
import { engineConfig } from '../helpers/fixture-config.ts';
import { hookLog, LOG_MODULE } from '../helpers/hook-log.ts';
import { assertValidReport } from '../helpers/report-schema.ts';
import { resultByTitle, runProject } from '../helpers/run-project.ts';

/**
 * `test` with a `gadget` over the engine's `context.gadget`: it pokes the
 * engine's gadget, then hands over a wrapper that tags every poke.
 */
const SUPPORT = `import { test as base } from 'e2e';
import { log } from './log.ts';

type Gadget = { poke(what: string): Promise<string> };
export const test = base.extend<{ gadget: Gadget }>({
  gadget: async ({ context, platform }, use) => {
    const { gadget } = context as unknown as { gadget: Gadget };
    log('setup:gadget:' + await gadget.poke('override on ' + platform));
    await use({ poke: async (what: string) => 'wrapped ' + await gadget.poke(what) });
    log('teardown:gadget:' + await gadget.poke('teardown'));
  },
});
`;

describe('fixtures that extend a built-in', () => {
  it(
    'runs a fixture for each test that names it, and chains an override on it and on the app built-in',
    async () => {
      const file = `import { test } from './support.ts';
import { log } from './log.ts';

const twice = test.extend({
  gadget: async ({ gadget }, use) => {
    log('setup:second');
    await use({ poke: async (what: string) => 'twice ' + await gadget.poke(what) });
    log('teardown:second');
  },
  app: async ({ app, gadget }, use) => {
    log('setup:app:' + typeof app.open + ':' + await gadget.poke('app'));
    await use(app);
  },
});

test.beforeEach(async ({ gadget }) => log('beforeEach:' + await gadget.poke('each')));
test('extended', async ({ gadget }) => log('body:' + await gadget.poke('one')));
test('names nothing', ({ platform }) => log('body:' + platform));
twice('chained', async ({ gadget, app }) => log('body:' + await gadget.poke('two') + ':' + typeof app.open));
`;
      const log = hookLog('override-test-scope');
      const fake = createFakeEngine({ gadget: true });
      const { outcome, project } = await runProject(
        { 'tests/log.ts': LOG_MODULE, 'tests/support.ts': SUPPORT, 'tests/a.e2e.ts': file },
        { config: engineConfig(fake.engine) },
      );
      try {
        assertValidReport(outcome.report);
        expect(outcome.report.run.errors).toEqual([]);
        for (const title of ['extended', 'names nothing', 'chained']) expect(resultByTitle(outcome, title).status).toBe('passed');
        expect(log.lines()).toEqual([
          'setup:gadget:poked override on fake',
          'beforeEach:wrapped poked each',
          'body:wrapped poked one',
          'teardown:gadget:poked teardown',
          // The file-level beforeEach names the gadget, so the override runs for this test too.
          'setup:gadget:poked override on fake',
          'beforeEach:wrapped poked each',
          'body:fake',
          'teardown:gadget:poked teardown',
          'setup:gadget:poked override on fake',
          'setup:second',
          'setup:app:function:twice wrapped poked app',
          'beforeEach:twice wrapped poked each',
          'body:twice wrapped poked two:function',
          'teardown:second',
          'teardown:gadget:poked teardown',
        ]);
        // The engine's own member recorded every call as a step of the test that made it.
        const steps = resultByTitle(outcome, 'extended').attempts[0]!.steps.map((step) => `${step.api} ${step.label}`);
        expect(steps).toEqual(['gadget.poke override on fake', 'gadget.poke each', 'gadget.poke one', 'gadget.poke teardown']);
      } finally {
        project.cleanup();
      }
    },
    120_000,
  );

  it(
    'sets an override of an auto fixture up for every test only if it declares auto',
    async () => {
      const support = (options: string) => `import { test as base } from 'e2e';
import { log } from './log.ts';

export const test = base
  .extend<{ seed: string }>({
    seed: [async ({}, use) => {
      log('setup:seed');
      await use('seeded');
    }, { auto: true }],
  })
  .extend({
    seed: ${options},
  });
`;
      const override = `async ({ seed }, use) => {
      log('setup:override:' + seed);
      await use(seed + '!');
    }`;
      const file = `import { test } from './support.ts';
import { log } from './log.ts';

test('names nothing', () => log('body'));
test('names it', ({ seed }) => log('body:' + seed));
`;
      const log = hookLog('override-auto');
      const onDemand = await runProject(
        { 'tests/log.ts': LOG_MODULE, 'tests/support.ts': support(override), 'tests/a.e2e.ts': file },
        { config: engineConfig(createFakeEngine().engine) },
      );
      try {
        assertValidReport(onDemand.outcome.report);
        expect(onDemand.outcome.report.run.errors).toEqual([]);
        // The override is set up only for the test that names it, and the base through it.
        expect(log.lines()).toEqual(['body', 'setup:seed', 'setup:override:seeded', 'body:seeded!']);
      } finally {
        onDemand.project.cleanup();
      }
      const autoLog = hookLog('override-auto-declared');
      const auto = await runProject(
        { 'tests/log.ts': LOG_MODULE, 'tests/support.ts': support(`[${override}, { auto: true }]`), 'tests/a.e2e.ts': file },
        { config: engineConfig(createFakeEngine().engine) },
      );
      try {
        assertValidReport(auto.outcome.report);
        expect(auto.outcome.report.run.errors).toEqual([]);
        expect(autoLog.lines()).toEqual(['setup:seed', 'setup:override:seeded', 'body', 'setup:seed', 'setup:override:seeded', 'body:seeded!']);
      } finally {
        auto.project.cleanup();
      }
    },
    120_000,
  );

  it(
    "hands the test's own context the overrides of app and screen, and a context the test made its own",
    async () => {
      const support = `import { test as base } from 'e2e';
import { log } from './log.ts';

export const test = base.extend({
  app: async ({ app }, use) => {
    log('setup:app');
    await use({ ...app, open: async (url) => { log('open:' + url); await app.open(url); } });
  },
  screen: async ({ screen }, use) => {
    await use(new Proxy(screen, {}));
  },
});

// An override of app that names context: the context it gets holds the app it extends,
// and no other override, so the agent override naming app closes no cycle through it.
export const extending = base.extend({
  app: async ({ app, context }, use) => {
    log('extends:' + (context.app === app));
    await use(app);
  },
  agent: async ({ app }, use) => {
    log('agent:' + (typeof app.open));
    await use(undefined);
  },
});
`;
      const file = `import { test, extending } from './support.ts';
import { log } from './log.ts';

test('names app and context', async ({ app, screen, context }) => {
  await app.open('/a');
  await context.app.open('/b');
  const [first] = await context.screens();
  log('same:' + (context.app === app) + ':' + (context.screen === screen) + ':' + (first === screen));
});
test('names context only', async ({ context }) => {
  await context.app.open('/c');
});
test('makes a context', async ({ context }) => {
  const other = await context.create({ name: 'other' });
  await other.app.open('/d');
  log('made:' + (other.app === context.app) + ':' + (other.screen === context.screen));
});
extending('extends app through context', ({ app, context }) => log('body:' + (context.app === app)));
`;
      const log = hookLog('override-context');
      const fake = createFakeEngine({ screens: {} });
      const { outcome, project } = await runProject(
        { 'tests/log.ts': LOG_MODULE, 'tests/support.ts': support, 'tests/a.e2e.ts': file },
        { config: engineConfig(fake.engine) },
      );
      try {
        assertValidReport(outcome.report);
        expect(outcome.report.run.errors).toEqual([]);
        for (const title of ['names app and context', 'names context only', 'makes a context', 'extends app through context']) {
          expect(resultByTitle(outcome, title).status).toBe('passed');
        }
        expect(log.lines()).toEqual([
          'setup:app',
          'open:/a',
          'open:/b',
          'same:true:true:true',
          // Naming context sets the override of app up, as naming app does.
          'setup:app',
          'open:/c',
          // A made context holds its own app and screen: no override reaches it.
          'setup:app',
          'made:false:false',
          'extends:true',
          // The test names context, so the agent override is set up, on the app override.
          'agent:function',
          'body:true',
        ]);
      } finally {
        project.cleanup();
      }
    },
    120_000,
  );

  it(
    'refuses a worker-scoped override of a built-in that is a test fixture, before anything runs',
    async () => {
      const support = `import { test as base } from 'e2e';

export const test = base.extend({
  app: [async ({ app }, use) => { await use(app); }, { scope: 'worker' }],
} as never);
`;
      const file = `import { test } from './support.ts';\ntest('one', async ({ app }) => void app);\n`;
      const fake = createFakeEngine();
      const refused = await runProject({ 'tests/support.ts': support, 'tests/a.e2e.ts': file }, { config: engineConfig(fake.engine) });
      try {
        expect(refused.outcome.report.run.errors.map(({ code, message }) => ({ code, message }))).toEqual([
          {
            code: 'COLLECTION_ERROR',
            message: expect.stringMatching(
              /^tests\/support\.ts:\d+: worker fixture "app" names "app", a test fixture: beforeAll, afterAll, and worker fixtures see worker fixtures only/,
            ),
          },
        ]);
        expect(fake.events).toEqual([]);
      } finally {
        refused.project.cleanup();
      }
    },
    120_000,
  );
});
