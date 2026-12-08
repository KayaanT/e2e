/**
 * `context.create()`: a second context of the test's target, on a fresh
 * handle of its engine. Its steps are in the test's record under its name,
 * its video among the test's artifacts, its agent's recordings keyed by its
 * name, and it closes with the test or through its own `close()`.
 */

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { encodeSync } from '@swc/anyfiles-image';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StepExecutor, StepExecutorContext } from '@e2e-dev/core/lib/agent/executor';
import type { RunOutcome } from '../../src/run/runner.ts';
import { createFakeEngine, FAKE_APP, FAKE_APP_URL, type FakeEngineBehavior, type FakeEngineHandle } from '../helpers/fake-engine.ts';
import { nodeIdFor } from '../helpers/fake-loop-model.ts';
import { engineConfig } from '../helpers/fixture-config.ts';
import { assertValidReport } from '../helpers/report-schema.ts';
import { createProject, resultByTitle, runExisting, runProject, type FixtureProject } from '../helpers/run-project.ts';
import { readEntries } from '../helpers/trace-cache.ts';

const SETUP = `import { test } from 'e2e';

test.setup('signs the author in', { sessions: ['author'] }, async ({ app, session }) => {
  await app.open();
  await session.save('author');
});

test.setup('signs the reviewer in', { sessions: ['reviewer'] }, async ({ app, session }) => {
  await app.open();
  await session.save('reviewer');
});

test.setup('signs a stranger in', { sessions: ['stranger'] }, async ({ app, session }) => {
  await app.open();
  await session.save('stranger');
});
`;

const SUITE = `import { test, expect, describe } from 'e2e';

const refusal = async (making) => {
  try {
    await making;
  } catch (cause) {
    return cause.code + ': ' + cause.message;
  }
  return 'made';
};

test('two users drive the app', { session: 'author', sessions: ['reviewer'] }, async ({ app, screen, context }) => {
  const reviewer = await context.create({ name: 'reviewer', session: 'reviewer' });
  globalThis.contextCreateFacts = { name: reviewer.name, target: reviewer.target, own: context.name };
  await app.open();
  await reviewer.app.open('/review');
  await screen.getByRole('button', 'Increment').tap();
  await expect(reviewer.screen.getByRole('status', 'Count')).toHaveText('0');
  await reviewer.screen.getByRole('button', 'Increment').tap();
  await reviewer.screen.getByRole('button', 'Increment').tap();
  await expect(screen.getByRole('status', 'Count')).toHaveText('1');
  await expect(reviewer.screen.getByRole('status', 'Count')).toHaveText('2');
});

test('closes a context early and names another like it', async ({ app, context }) => {
  await app.open();
  const guest = await context.create({ name: 'guest' });
  await guest.app.open('/first');
  await guest.close();
  await guest.close();
  const after = await refusal(guest.app.open('/after-close'));
  const again = await context.create({ name: 'guest' });
  await again.app.open('/second');
  globalThis.contextCreateClosed = { after };
});

test('makes a sibling from a made context', async ({ app, context }) => {
  await app.open();
  const second = await context.create({ name: 'second' });
  const third = await second.create({ name: 'third' });
  await third.app.open('/third');
  await second.app.open('/second');
});

test('refuses what create() cannot make', { sessions: ['reviewer'] }, async ({ app, context }) => {
  await app.open();
  const open = await context.create({ name: 'open' });
  globalThis.contextCreateRefused = {
    none: await refusal(context.create()),
    unnamed: await refusal(context.create({})),
    blank: await refusal(context.create({ name: '' })),
    path: await refusal(context.create({ name: '../up' })),
    own: await refusal(context.create({ name: 'default' })),
    ownCase: await refusal(context.create({ name: 'Default' })),
    launch: await refusal(context.create({ name: 'launch-1' })),
    twice: await refusal(context.create({ name: 'open' })),
    otherCase: await refusal(context.create({ name: 'OPEN' })),
    launchCase: await refusal(context.create({ name: 'Launch-2' })),
    video: await refusal(context.create({ name: 'Video' })),
    part: await refusal(context.create({ name: 'guest-part2' })),
    extra: await refusal(context.create({ name: 'other', sesion: 'reviewer' })),
    unlisted: await refusal(context.create({ name: 'other', session: 'stranger' })),
    closeOwn: await refusal(context.close()),
    fromMade: await refusal(open.create({ name: 'open' })),
  };
});

test('both users ask the agent the same thing', async ({ app, agent, screen, context }) => {
  const reviewer = await context.create({ name: 'reviewer' });
  await app.open();
  await reviewer.app.open();
  await agent.act('increment the counter');
  await reviewer.agent.act('increment the counter');
  await reviewer.agent.act('increment the counter');
  await expect(screen.getByRole('status', 'Count')).toHaveText('1');
  await expect(reviewer.screen.getByRole('status', 'Count')).toHaveText('2');
});

test('fails on the made context', async ({ app, context }) => {
  await app.open();
  const reviewer = await context.create({ name: 'reviewer' });
  await reviewer.app.open();
  await reviewer.screen.getByRole('button', 'Never there').tap();
});

test('never awaits the context it makes', async ({ app, context }) => {
  await app.open();
  context.create({ name: 'late' });
});

describe('a hook', () => {
  test.beforeEach(async ({ context }) => {
    globalThis.contextCreateFromHook = await context.create({ name: 'from-hook' });
  });

  test('uses the context its hook made', async ({ app }) => {
    await app.open();
    await globalThis.contextCreateFromHook.app.open('/from-the-hook');
  });
});
`;

const UNSUPPORTED = `import { test } from 'e2e';

test('asks an engine that hosts one context', async ({ app, context }) => {
  await app.open();
  try {
    await context.create({ name: 'reviewer' });
  } catch (cause) {
    globalThis.contextCreateUnsupported = cause.code + ': ' + cause.message;
    throw cause;
  }
});
`;

const scene: NonNullable<FakeEngineBehavior['scene']> = () => {
  const counter = { id: 'counter', role: 'status' as const, name: 'Count', text: '0' };
  return [
    counter,
    {
      id: 'increment', role: 'button' as const, name: 'Increment',
      on(action) {
        if (action.kind === 'tap') counter.text = String(Number(counter.text) + 1);
      },
    },
  ];
};

/** Taps Increment once, unless a replay already did. */
function incrementExecutor(calls: { count: number }): StepExecutor {
  return {
    name: 'increment-executor',
    version: 'test',
    async runStep(context: StepExecutorContext) {
      calls.count += 1;
      if ((context.replayedPrefix?.replayedActions.length ?? 0) === 0) {
        const observation = await context.observe();
        await context.actions.tap({ id: nodeIdFor(observation.text, /button "Increment"/) });
      }
      return { status: 'passed' as const, summary: 'incremented' };
    },
  };
}

interface Globals {
  contextCreateFacts?: { name: string; target: string; own: string };
  contextCreateClosed?: { after: string };
  contextCreateRefused?: Record<string, string>;
  contextCreateUnsupported?: string;
}
const globals = globalThis as Globals;

describe('context.create() inside a test', { timeout: 120_000 }, () => {
  let outcome: RunOutcome;
  let replayed: RunOutcome;
  let project: FixtureProject;
  let fake: FakeEngineHandle;
  let siblingsOfFirstRun: readonly FakeEngineHandle[];
  const calls = { count: 0 };
  let callsOfFirstRun = 0;
  let videosOnDisk: readonly string[] = [];

  beforeAll(async () => {
    fake = createFakeEngine({ video: true, state: true, sibling: true, scene });
    project = createProject({ 'tests/auth.setup.e2e.ts': SETUP, 'tests/contexts.e2e.ts': SUITE });
    const config = engineConfig(fake.engine, {
      video: 'on', actionTimeout: 300, assertionTimeout: 300, cleanupTimeout: 2_000,
      agents: { default: { executor: incrementExecutor(calls) } }, cache: 'read-write',
    });
    outcome = await runExisting(project, { config });
    siblingsOfFirstRun = [...fake.siblings];
    callsOfFirstRun = calls.count;
    // Read before the second run replaces the results directory.
    videosOnDisk = attemptOf('two users drive the app').artifacts.flatMap((artifact) => (artifact.kind === 'video' && artifact.path !== undefined && existsSync(path.join(results(), artifact.path)) ? [artifact.path] : []));
    replayed = await runExisting(project, { config, runOptions: { grep: [/both users ask the agent/] } });
  }, 120_000);

  afterAll(() => project?.cleanup());

  const attemptOf = (title: string, of: RunOutcome = outcome) => resultByTitle(of, title).attempts[0]!;
  const results = () => path.join(project.dir, '.e2e', 'results');

  it('records the made context\'s steps in the test\'s record, under its name and in the order they began', () => {
    const attempt = attemptOf('two users drive the app');
    expect(attempt.status, JSON.stringify(attempt.error)).toBe('passed');
    expect(attempt.steps.map((step) => [step.actor, step.api, step.status])).toEqual([
      [undefined, 'app.open', 'passed'],
      ['reviewer', 'app.open', 'passed'],
      [undefined, 'locator.tap', 'passed'],
      ['reviewer', 'expect.toHaveText', 'passed'],
      ['reviewer', 'locator.tap', 'passed'],
      ['reviewer', 'locator.tap', 'passed'],
      [undefined, 'expect.toHaveText', 'passed'],
      ['reviewer', 'expect.toHaveText', 'passed'],
    ]);
    expect(attempt.steps.map((step) => step.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(attempt.steps[1]!.source?.file).toBe('tests/contexts.e2e.ts');
    assertValidReport(outcome.report);
  });

  it('names the made context, on the test\'s target, beside the default one', () => {
    expect(globals.contextCreateFacts).toEqual({ name: 'reviewer', target: 'fake', own: 'default' });
  });

  it('runs the setup tests of the sessions the test lists, and no other', () => {
    expect(resultByTitle(outcome, 'signs the author in').status).toBe('passed');
    expect(resultByTitle(outcome, 'signs the reviewer in').status).toBe('passed');
    expect(outcome.results.find((result) => result.test.title === 'signs a stranger in')?.status).not.toBe('passed');
  });

  it('starts the made context from its saved session, on a handle of its own', () => {
    // The first sibling hosts the first test's reviewer: the setup tests and the test's own context ran on the config's handle.
    const [reviewer] = siblingsOfFirstRun;
    expect(reviewer!.restoredStates).toHaveLength(1);
    expect(reviewer!.stats()).toMatchObject({ inits: 1, attemptsStarted: 1, attemptsEnded: 1, disposes: 1 });
    expect(fake.restoredStates).toHaveLength(1);
  });

  it('keeps the made context\'s video among the test\'s artifacts, under its name', () => {
    const videos = attemptOf('two users drive the app').artifacts.filter((artifact) => artifact.kind === 'video');
    expect(videos.map((video) => video.actor)).toEqual([undefined, 'reviewer']);
    expect(videos[1]!.path).toMatch(/video\/reviewer\.webm$/);
    expect(videosOnDisk).toContain(videos[1]!.path);
  });

  it('closes every context a test made, whether the test closed it or not', () => {
    for (const sibling of siblingsOfFirstRun) {
      const stats = sibling.stats();
      expect(stats.attemptsEnded).toBe(stats.attemptsStarted);
      expect(stats.disposes).toBe(stats.inits);
    }
  });

  it('closes a context early, once, and frees its name', () => {
    const attempt = attemptOf('closes a context early and names another like it');
    expect(attempt.status, JSON.stringify(attempt.error)).toBe('passed');
    expect(globals.contextCreateClosed?.after).toMatch(/^CANCELLED: .*context "guest" is closed/);
    expect(attempt.steps.filter((step) => step.actor === 'guest').map((step) => [step.label, step.status])).toEqual([['/first', 'passed'], ['/after-close', 'cancelled'], ['/second', 'passed']]);
    const videos = attempt.artifacts.filter((artifact) => artifact.kind === 'video' && artifact.actor === 'guest');
    // The second context of the name has a video of its own, which no name can be mistaken for: `~` is in none.
    expect(videos.map((video) => path.basename(video.path!))).toEqual(['guest.webm', 'guest~2.webm']);
  });

  it('makes a sibling of the test from a made context', () => {
    const attempt = attemptOf('makes a sibling from a made context');
    expect(attempt.status, JSON.stringify(attempt.error)).toBe('passed');
    expect(attempt.steps.map((step) => [step.actor, step.label])).toEqual([[undefined, '/'], ['third', '/third'], ['second', '/second']]);
  });

  it('refuses a bad name, a name taken, a session the test does not list, and closing the default context', () => {
    expect(attemptOf('refuses what create() cannot make').status).toBe('passed');
    const refused = globals.contextCreateRefused!;
    expect(refused['none']).toMatch(/^INVALID_ARGUMENT: context\.create\(\) takes \{ name \}/);
    for (const key of ['unnamed', 'blank', 'path']) expect(refused[key], key).toMatch(/^INVALID_ARGUMENT: context\.create\(\) needs a name/);
    expect(refused['own']).toMatch(/^INVALID_ARGUMENT: .*"default": that is the test's own/);
    expect(refused['ownCase']).toMatch(/^INVALID_ARGUMENT: .*"Default": that is the test's own/);
    expect(refused['launch']).toMatch(/^INVALID_ARGUMENT: .*"launch-1"/);
    expect(refused['twice']).toMatch(/^INVALID_ARGUMENT: .*already made a context named "open"/);
    // Two names that differ only in case would share a video file and a screenshot name.
    expect(refused['otherCase']).toMatch(/^INVALID_ARGUMENT: .*already made a context named "OPEN".*case does not tell two names apart/);
    expect(refused['launchCase']).toMatch(/^INVALID_ARGUMENT: .*"Launch-2": a session opened with launch\(\) is called that/);
    expect(refused['video']).toMatch(/^INVALID_ARGUMENT: .*"Video": the test's own video is called that/);
    // A later part of a video is `<key>~part<n>`, which no name can be.
    expect(refused['part']).toBe('made');
    expect(refused['fromMade']).toMatch(/^INVALID_ARGUMENT: .*already made a context named "open"/);
    expect(refused['extra']).toMatch(/^INVALID_ARGUMENT: .*sesion/);
    expect(refused['unlisted']).toMatch(/^INVALID_CONFIG: .*session: "stranger".*does not list.*add sessions: \["stranger"\] to the test's options/s);
    expect(refused['closeOwn']).toMatch(/^INVALID_ARGUMENT: context\.close\(\) closes a context that context\.create\(\) made/);
  });

  it('fails the test with the made context\'s failure, under its name', () => {
    const attempt = attemptOf('fails on the made context');
    expect(attempt.status).toBe('failed');
    expect(attempt.steps.at(-1)).toMatchObject({ actor: 'reviewer', api: 'locator.tap', status: 'failed' });
  });

  it('fails a test that never awaited create(), and leaves nothing open', () => {
    const attempt = attemptOf('never awaits the context it makes');
    expect(attempt.status).toBe('failed');
    expect(attempt.error).toMatchObject({ code: 'STEP_NOT_AWAITED' });
    expect(attempt.error?.message).toContain('context.create()');
  });

  it('gives a test the context its beforeEach made', () => {
    const attempt = attemptOf('uses the context its hook made');
    expect(attempt.status, JSON.stringify(attempt.error)).toBe('passed');
    expect(attempt.steps.map((step) => [step.actor, step.label])).toEqual([[undefined, '/'], ['from-hook', '/from-the-hook']]);
  });

  it('runs the made context\'s agent with the test\'s agent, and records each context\'s steps apart', () => {
    const attempt = attemptOf('both users ask the agent the same thing');
    expect(attempt.status, JSON.stringify(attempt.error)).toBe('passed');
    const acts = attempt.steps.filter((step) => step.api === 'agent.act');
    expect(acts.map((step) => [step.actor, step.agent, step.cache?.mode, step.cache?.write])).toEqual([
      [undefined, 'default', 'missed', 'saved'],
      ['reviewer', 'default', 'missed', 'saved'],
      ['reviewer', 'default', 'missed', 'saved'],
    ]);
    expect(callsOfFirstRun).toBe(3);
    const recorded = readEntries(project).map(({ entry }) => entry.payload.recordedFor);
    expect(recorded.map((step) => [step?.actor, step?.callIndex]).toSorted()).toEqual([['reviewer', 0], ['reviewer', 1], [undefined, 0]].toSorted());
  });

  it('replays each context\'s recordings on the next run, with no executor call', () => {
    const attempt = attemptOf('both users ask the agent the same thing', replayed);
    expect(attempt.status, JSON.stringify(attempt.error)).toBe('passed');
    const acts = attempt.steps.filter((step) => step.api === 'agent.act');
    expect(acts.map((step) => [step.actor, step.cache?.mode])).toEqual([[undefined, 'self-finalized'], ['reviewer', 'self-finalized'], ['reviewer', 'self-finalized']]);
    expect(calls.count).toBe(callsOfFirstRun);
  });
});

const OWN_CHECKS = `import { test, expect } from 'e2e';

test('only the made context checks what its agent did', async ({ context }) => {
  const reviewer = await context.create({ name: 'reviewer' });
  await reviewer.app.open();
  await reviewer.agent.act('increment the counter');
  await expect(reviewer.screen.getByRole('status', 'Count')).toHaveText('1');
});

test('nothing checks what the made context\\'s agent did', async ({ context }) => {
  const reviewer = await context.create({ name: 'reviewer' });
  await reviewer.app.open();
  await reviewer.agent.act('increment the counter');
});

test('makes a context again under a closed one\\'s name', async ({ context }) => {
  const first = await context.create({ name: 'Guest' });
  await first.app.open();
  await first.agent.act('increment the counter');
  await expect(first.screen.getByRole('status', 'Count')).toHaveText('1');
  await first.close();
  const again = await context.create({ name: 'guest' });
  await again.app.open();
  await again.agent.act('increment the counter');
  await expect(again.screen.getByRole('status', 'Count')).toHaveText('1');
});
`;

describe('a made context\'s own checks, and a name taken again', { timeout: 60_000 }, () => {
  let outcome: RunOutcome;
  let project: FixtureProject;

  beforeAll(async () => {
    const fake = createFakeEngine({ video: true, sibling: true, scene });
    project = createProject({ 'tests/own.e2e.ts': OWN_CHECKS });
    outcome = await runExisting(project, {
      config: engineConfig(fake.engine, { video: 'on', actionTimeout: 300, assertionTimeout: 300, agents: { default: { executor: incrementExecutor({ count: 0 }) } }, cache: 'read-write' }),
    });
  }, 60_000);

  afterAll(() => project?.cleanup());

  const actsOf = (title: string) => {
    const attempt = resultByTitle(outcome, title).attempts[0]!;
    expect(attempt.status, JSON.stringify(attempt.error)).toBe('passed');
    return attempt.steps.filter((step) => step.api === 'agent.act').map((step) => [step.actor, step.cache?.write]);
  };

  it('saves a recording that only a check of the made context confirmed, and none that nothing confirmed', () => {
    expect(actsOf('only the made context checks what its agent did')).toEqual([['reviewer', 'saved']]);
    expect(actsOf('nothing checks what the made context\'s agent did')).toEqual([['reviewer', 'unconfirmed']]);
  });

  it('keys the second context of a name apart from the first, whatever the case: its recordings and its video', () => {
    const title = 'makes a context again under a closed one\'s name';
    expect(actsOf(title)).toEqual([['Guest', 'saved'], ['guest', 'saved']]);
    const recorded = readEntries(project).map(({ entry }) => entry.payload.recordedFor);
    expect(recorded.map((step) => [step?.actor, step?.callIndex]).toSorted()).toEqual([['Guest', 0], ['guest~2', 0], ['reviewer', 0]].toSorted());
    const videos = resultByTitle(outcome, title).attempts[0]!.artifacts.filter((artifact) => artifact.kind === 'video' && artifact.actor !== undefined);
    expect(videos.map((video) => [video.actor, path.basename(video.path!)])).toEqual([['Guest', 'Guest.webm'], ['guest', 'guest~2.webm']]);
  });
});

const CANCELLED = `import { test } from 'e2e';

test('never awaits the context it makes', async ({ app, context }) => {
  await app.open();
  context.create({ name: 'late' });
  // Long enough for the context's engine to have begun starting.
  await new Promise((resolve) => setTimeout(resolve, 100));
});

test('runs next', async ({ app }) => {
  await app.open();
});
`;

describe('a create() the test left in flight', { timeout: 60_000 }, () => {
  it('has closed what it opened before the next test starts', async () => {
    const order: string[] = [];
    const fake = createFakeEngine({
      sibling: true,
      scene,
      // The made context's engine is still starting when the body ends, and ignores the cancellation, as a browser launch does.
      onInit: async () => {
        order.push('init');
        if (order.length > 1) await new Promise((resolve) => setTimeout(resolve, 400));
      },
      onStartAttempt: (_context, index) => { order.push(`start:${index}`); },
      onDispose: () => { order.push('dispose'); },
    });
    const { outcome, project } = await runProject({ 'tests/one.e2e.ts': CANCELLED }, { config: engineConfig(fake.engine, { cleanupTimeout: 5_000 }) });
    try {
      const failed = resultByTitle(outcome, 'never awaits the context it makes').attempts[0]!;
      expect(failed.error).toMatchObject({ code: 'STEP_NOT_AWAITED' });
      expect(failed.cleanup).toBe('complete');
      expect(resultByTitle(outcome, 'runs next').status).toBe('passed');
      // The test's engine, its first attempt, the context's engine starting then ending, and only then the next test.
      expect(order).toEqual(['init', 'start:0', 'init', 'dispose', 'start:1', 'dispose']);
    } finally {
      project.cleanup();
    }
  });
});

describe('context.create() on an engine with no sibling', { timeout: 60_000 }, () => {
  it('fails with UNSUPPORTED_CAPABILITY and the reason', async () => {
    const fake = createFakeEngine({ scene });
    const { outcome, project } = await runProject({ 'tests/one.e2e.ts': UNSUPPORTED }, { config: engineConfig(fake.engine) });
    try {
      expect(resultByTitle(outcome, 'asks an engine that hosts one context').status).toBe('failed');
      expect(globals.contextCreateUnsupported).toBe('UNSUPPORTED_CAPABILITY: context.create() is not supported on target "fake": its engine runs one context per test. Open a second host with launch() from @e2e-dev/core.');
    } finally {
      project.cleanup();
    }
  });
});

describe('context.create() on an engine whose sibling refuses', { timeout: 60_000 }, () => {
  it('fails with the engine\'s own error, as the engine worded it', async () => {
    const fake = createFakeEngine({
      scene,
      sibling: true,
      onSibling: () => {
        throw Object.assign(new Error('this target attaches to a browser it did not start, which has one profile'), { code: 'UNSUPPORTED_CAPABILITY' });
      },
    });
    const { outcome, project } = await runProject({ 'tests/one.e2e.ts': UNSUPPORTED }, { config: engineConfig(fake.engine) });
    try {
      expect(resultByTitle(outcome, 'asks an engine that hosts one context').status).toBe('failed');
      expect(globals.contextCreateUnsupported).toBe('UNSUPPORTED_CAPABILITY: this target attaches to a browser it did not start, which has one profile');
    } finally {
      project.cleanup();
    }
  });
});

describe('context.create() on an engine whose prepare hands its workers a lease', { timeout: 60_000 }, () => {
  it('gives the made context the lease its own handle prepared, not the test\'s', async () => {
    let leased = 0;
    const fake = createFakeEngine({ scene, sibling: true, preparedEnv: () => ({ FAKE_LEASE: `lease-${++leased}` }) });
    const { outcome, project } = await runProject({ 'tests/one.e2e.ts': UNSUPPORTED }, { config: engineConfig(fake.engine) });
    try {
      expect(resultByTitle(outcome, 'asks an engine that hosts one context').status).toBe('passed');
      expect(fake.inits.map((info) => info.env['FAKE_LEASE'])).toEqual(['lease-1']);
      expect(fake.siblings[0]!.inits.map((info) => info.env['FAKE_LEASE'])).toEqual(['lease-2']);
    } finally {
      project.cleanup();
    }
  });
});

const RECORDED = `import { test } from 'e2e';

test('records a span in a made context', { video: 'off' }, async ({ app, context }) => {
  await app.open();
  const guest = await context.create({ name: 'guest' });
  await guest.app.open('/guest');
  await guest.app.startRecording({ name: 'checkout' });
  await guest.app.stopRecording();
  await guest.close();
});
`;

describe('app.startRecording in a made context', { timeout: 60_000 }, () => {
  it('keeps the recording among the test\'s artifacts after the context closed, with the test\'s video off', async () => {
    const fake = createFakeEngine({ video: true, sibling: true, scene });
    const { outcome, project } = await runProject({ 'tests/one.e2e.ts': RECORDED }, { config: engineConfig(fake.engine) });
    try {
      const attempt = resultByTitle(outcome, 'records a span in a made context').attempts[0]!;
      expect(attempt.status, JSON.stringify(attempt.error)).toBe('passed');
      const videos = attempt.artifacts.filter((artifact) => artifact.kind === 'video');
      expect(videos.map((video) => [video.actor, video.path?.split('/').slice(-2).join('/')])).toEqual([['guest', 'recordings/guest-001-checkout.webm']]);
      expect(existsSync(path.join(project.dir, '.e2e', 'results', videos[0]!.path!))).toBe(true);
      const stopped = attempt.steps.find((step) => step.api === 'app.stopRecording');
      expect(stopped?.artifacts).toEqual([videos[0]!.id]);
    } finally {
      project.cleanup();
    }
  });
});

const RETRIED = `import { test, expect } from 'e2e';

test('makes a context again after its first opening failed', async ({ context }) => {
  let alice;
  try {
    alice = await context.create({ name: 'alice' });
  } catch (cause) {
    globalThis.contextCreateRetried = cause.message;
    alice = await context.create({ name: 'alice' });
  }
  await alice.app.open();
  await alice.agent.act('increment the counter');
  await expect(alice.screen.getByRole('status', 'Count')).toHaveText('1');
});
`;

describe('a create() made again after it failed to open', { timeout: 60_000 }, () => {
  it('keys the context that opened as the first of its name: its recordings and its video', async () => {
    let inits = 0;
    const fake = createFakeEngine({
      video: true, sibling: true, scene,
      // The test's own engine starts, the first context's does not, the second's does.
      onInit: () => {
        inits += 1;
        if (inits === 2) throw new Error('the browser did not start');
      },
    });
    const { outcome, project } = await runProject({ 'tests/one.e2e.ts': RETRIED }, {
      config: engineConfig(fake.engine, { video: 'on', actionTimeout: 300, assertionTimeout: 300, agents: { default: { executor: incrementExecutor({ count: 0 }) } }, cache: 'read-write' }),
    });
    try {
      const attempt = resultByTitle(outcome, 'makes a context again after its first opening failed').attempts[0]!;
      expect(attempt.status, JSON.stringify(attempt.error)).toBe('passed');
      expect((globalThis as { contextCreateRetried?: string }).contextCreateRetried).toContain('the browser did not start');
      expect(readEntries(project).map(({ entry }) => entry.payload.recordedFor?.actor)).toEqual(['alice']);
      expect(attempt.artifacts.flatMap((artifact) => (artifact.kind === 'video' && artifact.actor !== undefined ? [path.basename(artifact.path!)] : []))).toEqual(['alice.webm']);
    } finally {
      project.cleanup();
    }
  });
});

const NEVER_AWAITED = `import { test } from 'e2e';
import { launch } from '@e2e-dev/core';
import { createFakeEngine, FAKE_APP } from '../../../helpers/fake-engine.ts';

// Long enough for the opening to have failed while the body still runs.
const later = () => new Promise((resolve) => setTimeout(resolve, 300));

test('never awaits a context that fails to open', async ({ app, context }) => {
  await app.open();
  context.create({ name: 'late' });
  await later();
});

test('never awaits a host that fails to launch', async ({ app }) => {
  await app.open();
  launch(createFakeEngine({ onInit: () => { throw new Error('the second browser did not start'); } }).engine, { app: FAKE_APP, handleSignals: false });
  await later();
});

test('never awaits a session that fails to open', async ({ app }) => {
  await app.open();
  const host = await launch(createFakeEngine({ onStartAttempt: () => { throw new Error('the second session did not start'); } }).engine, { app: FAKE_APP, handleSignals: false });
  host.newSession();
  await later();
});
`;

describe('an opening the test never awaited, which rejects while the test runs', { timeout: 60_000 }, () => {
  it('fails the test with what the opening rejected with', async () => {
    let inits = 0;
    const fake = createFakeEngine({
      sibling: true,
      scene,
      onInit: () => {
        inits += 1;
        if (inits === 2) throw new Error('the context did not start');
      },
    });
    const { outcome, project } = await runProject({ 'tests/one.e2e.ts': NEVER_AWAITED }, { config: engineConfig(fake.engine, { cleanupTimeout: 5_000 }) });
    try {
      const failed = (title: string) => {
        const attempt = resultByTitle(outcome, title).attempts[0]!;
        return [attempt.status, attempt.error?.message];
      };
      expect(failed('never awaits a context that fails to open')).toEqual(['failed', expect.stringContaining('the context did not start')]);
      expect(failed('never awaits a host that fails to launch')).toEqual(['failed', expect.stringContaining('the second browser did not start')]);
      expect(failed('never awaits a session that fails to open')).toEqual(['failed', expect.stringContaining('the second session did not start')]);
    } finally {
      project.cleanup();
    }
  });
});

const FAILED_SETUP = `import { test } from 'e2e';

test.setup('signs the reviewer in', { sessions: ['reviewer'] }, async () => {
  throw new Error('the sign-in page is down');
});

test('needs the reviewer for a second context', { sessions: ['reviewer'] }, async ({ context }) => {
  await context.create({ name: 'reviewer', session: 'reviewer' });
});
`;

describe('a test that lists a session whose setup failed', { timeout: 60_000 }, () => {
  it('is skipped as one that starts from that session is', async () => {
    const fake = createFakeEngine({ state: true, sibling: true, scene });
    const { outcome, project } = await runProject({ 'tests/one.e2e.ts': FAILED_SETUP }, { config: engineConfig(fake.engine) });
    try {
      const result = resultByTitle(outcome, 'needs the reviewer for a second context');
      expect(result.status).toBe('skipped');
      expect(result.skip).toMatchObject({ cause: 'setup-failed', reason: 'setup for session "reviewer" failed' });
      expect(fake.siblings).toHaveLength(0);
    } finally {
      project.cleanup();
    }
  });
});

const SCREENSHOTS = `import { test, expect } from 'e2e';

test('Both users see the counter', async ({ app, screen, context }) => {
  const reviewer = await context.create({ name: 'Reviewer' });
  await app.open('/');
  await reviewer.app.open('/');
  await expect(screen).toHaveScreenshot({ timeout: 1000 });
  await expect(reviewer.screen).toHaveScreenshot({ timeout: 1000 });
  await expect(reviewer.screen).toHaveScreenshot({ timeout: 1000 });
  await expect(reviewer.screen).toHaveScreenshot('reviewer-home.png', { timeout: 1000 });
  await reviewer.close();
  const again = await context.create({ name: 'reviewer' });
  await again.app.open('/');
  await expect(again.screen).toHaveScreenshot({ timeout: 1000 });
});
`;

describe('toHaveScreenshot on a made context', { timeout: 60_000 }, () => {
  it('keeps its screenshots beside the test file, the unnamed ones under the context\'s name', async () => {
    const [width, height] = [1280, 720];
    const data = new Uint8Array(encodeSync({ width, height, data: new Uint8Array(width * height * 4).fill(255) }, { format: 'png' }));
    const fake = createFakeEngine({ platform: 'web', sibling: true, scene, pixels: () => ({ pixels: { data, mediaType: 'image/png', width, height, scale: 1 } }) });
    const { outcome, project } = await runProject(
      { 'tests/shots.e2e.ts': SCREENSHOTS },
      { appUrl: FAKE_APP_URL, config: { targets: [{ name: 'fake', engine: fake.engine, app: FAKE_APP }] }, runOptions: { updateSnapshots: true } },
    );
    try {
      const attempt = resultByTitle(outcome, 'Both users see the counter').attempts[0]!;
      expect(attempt.error).toBeUndefined();
      expect(attempt.status).toBe('passed');
      const suffix = `-fake-${process.platform}.png`;
      expect(readdirSync(path.join(project.dir, 'tests', 'shots.e2e.ts-snapshots')).toSorted()).toEqual([
        `both-users-see-the-counter--reviewer-1${suffix}`,
        `both-users-see-the-counter--reviewer-2${suffix}`,
        // The second context of the name counts from 1 again, in files of its own.
        `both-users-see-the-counter--reviewer~2-1${suffix}`,
        `both-users-see-the-counter-1${suffix}`,
        `reviewer-home${suffix}`,
      ]);
      expect(attempt.steps.filter((step) => step.api === 'expect.toHaveScreenshot').map((step) => step.actor)).toEqual([undefined, 'Reviewer', 'Reviewer', 'Reviewer', 'reviewer']);
    } finally {
      project.cleanup();
    }
  });
});
