import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { publishAttempt } from '@e2e-dev/core/lib/expect/attempt';
import { SoftFailures } from '@e2e-dev/core/lib/expect/soft';
import { isAbandonedRejection } from '@e2e-dev/core/lib/internal/abandoned';
import { InfrastructureError, TestError } from '@e2e-dev/core/lib/internal/errors';
import { Deadline } from '@e2e-dev/core/lib/internal/time';
import { AttemptBudget } from '@e2e-dev/core/lib/run/budget';
import type { ArtifactSink } from '@e2e-dev/core/lib/run/fixtures';
import { mirrorGuestSteps } from '@e2e-dev/core/lib/run/guest-steps';
import { StepRecorder, type StepProgress, type StepRecord } from '@e2e-dev/core/lib/run/steps';
import { AttemptGuestSessions } from '../../src/run/guests.ts';

const ROOT = path.resolve('/projects/shop');

/** A test's recorder, and a second session's recorder whose steps are mirrored into it as `actor`. */
function pair(actor = 'launch-1', options: { sessionRoot?: string; redact?: (text: string) => string } = {}) {
  const told: StepProgress[] = [];
  const test = new StepRecorder('test-attempt', { projectRoot: ROOT, onProgress: (progress) => told.push(progress), ...(options.redact === undefined ? {} : { redact: options.redact }) });
  const mirror = mirrorGuestSteps(test, actor, options.sessionRoot ?? ROOT);
  const session = new StepRecorder('session-attempt', { mirror: mirror.progress });
  return { test, session, mirror, told };
}

describe('the steps of a session a test drives beside its own', () => {
  it('records each under the session\'s name, at the index its start takes', async () => {
    const { test, session } = pair();
    await test.run('app', 'app.open', '/', async () => undefined);
    await session.run('locator', 'locator.tap', 'Confirm', async () => {
      session.recordEvent({ kind: 'engine', startedAt: new Date().toISOString(), durationMs: 3, status: 'passed', detail: 'tap button "Confirm"' });
    });
    await test.run('locator', 'locator.tap', 'Send', async () => undefined);
    expect(test.all().map((step) => [step.index, step.id, step.actor, step.api, step.label])).toEqual([
      [0, 'test-attempt:0', undefined, 'app.open', '/'],
      [1, 'test-attempt:1', 'launch-1', 'locator.tap', 'Confirm'],
      [2, 'test-attempt:2', undefined, 'locator.tap', 'Send'],
    ]);
    expect(test.all()[1]!.events.map((event) => event.detail)).toEqual(['tap button "Confirm"']);
    expect(test.all()[1]!.artifacts).toEqual([]);
  });

  it('tells reporters of the step under the test\'s own identity, with the session\'s name', async () => {
    const { session, told } = pair('launch-2');
    await session.run('app', 'app.open', '/b', async () => undefined);
    expect(told.map((progress) => [progress.phase, progress.identity])).toEqual([
      ['start', { attemptId: 'test-attempt', attemptIndex: 0, stepId: 'test-attempt:0', stepIndex: 0, actor: 'launch-2' }],
      ['end', { attemptId: 'test-attempt', attemptIndex: 0, stepId: 'test-attempt:0', stepIndex: 0, actor: 'launch-2' }],
    ]);
  });

  it('keeps a failed step\'s status and error', async () => {
    const { test, session } = pair();
    await expect(session.run('locator', 'locator.tap', 'Missing', async () => { throw new Error('no such button'); })).rejects.toThrow('no such button');
    expect(test.all()[0]).toMatchObject({ actor: 'launch-1', status: 'failed', error: { message: 'no such button' } });
  });

  it('takes what an agent step spent, as a copy the session cannot change afterwards', async () => {
    const { test, session } = pair();
    const model = { provider: 'gateway', model: 'm', endpoint: 'e', adapterVersion: '1', policyVersion: '1', calls: 2, tokenAccounting: 'provider' as const, peakTokensPerCall: 10, inputTokens: 30, outputTokens: 5 };
    const turns = [{ index: 1, calls: ['tap({"target":"n1"})'], outcome: 'tapped' }];
    await session.run('agent', 'agent.act', 'Confirm the order', async () => {
      session.attachAgentDetails({ metrics: { modelCalls: 2, actionSteps: 1, observationBytes: 9, contextBytes: 9, ledgerBytes: 0 }, model, turns });
    });
    expect(test.all()[0]).toMatchObject({ kind: 'agent', actor: 'launch-1', metrics: { modelCalls: 2 }, model: { inputTokens: 30 }, turns });
    turns[0]!.outcome = 'changed by the session later';
    expect(test.all()[0]!.turns![0]!.outcome).toBe('tapped');
  });

  it('redacts the prose the session reports with the test\'s own redactor, whatever the session knew', async () => {
    const value = 'known-to-the-test-only-7719';
    const { test, session } = pair('launch-1', { redact: (text) => text.replaceAll(value, '<secret:otp>') });
    await expect(
      session.run('agent', 'agent.act', `the code ${value}`, async () => {
        session.recordEvent({ kind: 'model', startedAt: new Date().toISOString(), durationMs: 1, status: 'passed', detail: `typed ${value}`, reasoning: `I read ${value}` });
        session.attachAgentDetails({
          explanation: `the screen showed ${value}`,
          turns: [{ index: 1, calls: [`type({"text":"${value}"})`], outcome: `typed ${value}` }],
          cache: { mode: 'missed', replayedActions: 0, totalActions: 1, detail: `the screen read ${value}` },
        });
        throw new Error(`the screen read ${value}`);
      }),
    ).rejects.toThrow();
    expect(JSON.stringify(test.all())).not.toContain(value);
    expect(test.all()[0]).toMatchObject({
      label: 'the code <secret:otp>',
      explanation: 'the screen showed <secret:otp>',
      error: { message: 'the screen read <secret:otp>' },
      turns: [{ calls: ['type({"text":"<secret:otp>"})'], outcome: 'typed <secret:otp>' }],
      cache: { detail: 'the screen read <secret:otp>' },
    });
    expect(test.all()[0]!.events[0]).toMatchObject({ detail: 'typed <secret:otp>', reasoning: 'I read <secret:otp>' });
  });

  it('hands the test a long label whole, so the test redacts a value it alone knows past the report\'s cut', async () => {
    const value = 'known-to-the-test-only-7719';
    const { test, session } = pair('launch-1', { redact: (text) => text.replaceAll(value, '<secret:otp>') });
    const long = `${'x'.repeat(8185)}${value}`;
    await session.run('resource', 'request.get', long, async () => {});
    expect(test.all()[0]!.label).toBe(`${'x'.repeat(8185)}<secret:otp>`);
  });

  it('reads the session\'s test lines against the test\'s project, when the session\'s root is another directory', () => {
    const { test, mirror } = pair('launch-1', { sessionRoot: path.join(ROOT, 'packages', 'bot') });
    const theirs = (id: string, file: string): StepRecord => ({
      id, index: 0, kind: 'app', api: 'app.open', label: '/', source: { file, line: 12, column: 3 }, status: 'failed', startedAt: new Date().toISOString(), durationMs: 4, events: [], artifacts: [],
      error: { category: 'test', code: 'LOCATOR_NOT_FOUND', message: 'nothing matched', retryable: false, source: { file, line: 12, column: 9 } },
    });
    for (const record of [theirs('inside', '../../tests/shop.e2e.ts'), theirs('outside', '../../../elsewhere/run.ts')]) {
      mirror.progress({ phase: 'start', kind: 'app', api: 'app.open', label: '/' }, record);
      mirror.progress({ phase: 'end', kind: 'app', api: 'app.open', label: '/', status: 'failed', durationMs: 4, modelCalls: 0 }, record);
    }
    expect(test.all().map((step) => [step.source, step.error?.source])).toEqual([
      [{ file: 'tests/shop.e2e.ts', line: 12, column: 3 }, { file: 'tests/shop.e2e.ts', line: 12, column: 9 }],
      [undefined, undefined],
    ]);
  });

  it('leaves the session\'s steps out of what an agent of the test reads as the steps before its own, and files no event of the test under them', async () => {
    const { test, session } = pair();
    await test.run('app', 'app.open', '/', async () => undefined);
    await session.run('app', 'app.open', '/other', async () => undefined);
    expect(test.completed().map((step) => step.label)).toEqual(['/']);
    // The app navigated on its own after the session's step: that belongs to the test's last own step.
    test.recordAppEvent({ kind: 'navigation', line: 'navigated to /done' });
    expect(test.all().map((step) => step.events.length)).toEqual([1, 0]);
  });

  it('tells a step the attempt ended under as cancelled with what it did so far, and drops what the session reports afterwards', async () => {
    const { test, session, mirror, told } = pair();
    let finish = (): void => undefined;
    const running = session.run('locator', 'locator.waitFor', 'Slow', () => {
      session.recordEvent({ kind: 'engine', startedAt: new Date().toISOString(), durationMs: 1, status: 'passed', detail: 'looked once' });
      return new Promise<void>((resolve) => { finish = resolve; });
    });
    mirror.cut();
    expect(test.all()[0]).toMatchObject({ actor: 'launch-1', status: 'cancelled' });
    expect(test.all()[0]!.events.map((event) => event.detail)).toEqual(['looked once']);
    expect(told.at(-1)).toMatchObject({ phase: 'end', status: 'cancelled' });
    finish();
    await running;
    expect(test.all()[0]!.status).toBe('cancelled');
    await session.run('app', 'app.open', '/late', async () => undefined);
    expect(test.all()).toHaveLength(1);
  });
});

describe('what an attempt offers the hosts and sessions a test opens', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'e2e-guests-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function attempt(cleanupTimeout = 1_000) {
    const steps = new StepRecorder('test-attempt', { projectRoot: ROOT });
    const sink: ArtifactSink = { dir, register: () => 'artifact', link: () => 'artifact' };
    return { steps, guests: new AttemptGuestSessions(steps, sink, { keep: undefined, videoPrefix: '', cleanupTimeout }) };
  }
  /** A session, and what the attempt did to it. */
  function session(busy = false) {
    const seen = { closed: 0, abandoned: 0 };
    return {
      seen,
      session: { root: ROOT, busy: () => busy && seen.closed === 0, abandonRunning: () => { seen.abandoned += 1; return undefined; }, close: async () => { seen.closed += 1; } },
    };
  }

  it('tells a session opened under a name under that name, and leaves the launch-N count to the others', async () => {
    const { steps, guests } = attempt();
    const named = guests.offer.session({ name: 'reviewer', key: 'reviewer' }).take(session().session)!;
    const launched = guests.offer.session().take(session().session)!;
    await new StepRecorder('reviewer-attempt', { mirror: named.progress }).run('app', 'app.open', '/r', async () => undefined);
    await new StepRecorder('launch-attempt', { mirror: launched.progress }).run('app', 'app.open', '/l', async () => undefined);
    expect(steps.all().map((step) => [step.actor, step.label])).toEqual([['reviewer', '/r'], ['launch-1', '/l']]);
  });

  it('says where a session\'s step stands in the test\'s record, and lets its checks confirm what came before', async () => {
    const { steps, guests } = attempt();
    const guest = guests.offer.session({ name: 'reviewer', key: 'reviewer' }).take(session().session)!;
    const theirs = new StepRecorder('reviewer-attempt', { mirror: guest.progress });
    await steps.run('app', 'app.open', '/', async () => undefined);
    await theirs.run('agent', 'agent.act', 'post a note', async () => undefined);
    await steps.run('locator', 'locator.tap', 'Send', async () => undefined);
    await theirs.run('assertion', 'expect.toBeVisible', 'note', async () => undefined, { verifies: true });
    expect([guest.placed!(0), guest.placed!(1), guest.placed!(2)]).toEqual([1, 3, undefined]);
    expect(steps.lastVerifiedStepIndex).toBe(-1);
    guest.verified!(theirs.lastVerifiedStepIndex);
    // The check is the session's second step and the test's fourth: everything before it is confirmed.
    expect(steps.lastVerifiedStepIndex).toBe(3);
    guest.verified!(7);
    expect(steps.lastVerifiedStepIndex).toBe(3);
  });

  it('closes the sessions and hosts the test opened, once each, and releases a host only at the attempt\'s own end', async () => {
    const { guests } = attempt();
    const idle = session();
    const running = session(true);
    const host = { closed: 0, released: 0 };
    guests.offer.session().take(idle.session);
    guests.offer.session().take(running.session);
    guests.offer.host().take({ close: async () => { host.closed += 1; }, release: () => { host.released += 1; } });

    // The body is over: only the session a step still runs on is closed before teardown.
    await guests.quiesce();
    expect([idle.seen.closed, running.seen.closed, host.closed, host.released]).toEqual([0, 1, 0, 0]);

    expect(await guests.settle('passed')).toEqual([]);
    expect([idle.seen.closed, running.seen.closed, host.closed, host.released]).toEqual([1, 1, 1, 0]);
    // The host's secrets stay shared until the attempt's artifacts have settled.
    guests.release();
    expect(host.released).toBe(1);
  });

  it('fails the test for an opening the body left in flight, and expects the rejection of the opening it cancels', async () => {
    const { guests } = attempt();
    const opening = guests.offer.session();
    const launching = guests.offer.host();
    const errors = await guests.abandonRunning();
    expect(errors.map((error) => [error.code, error.message])).toEqual([
      ['STEP_NOT_AWAITED', expect.stringContaining('host.newSession()')],
      ['STEP_NOT_AWAITED', expect.stringContaining('launch()')],
    ]);
    expect([opening.signal.aborted, launching.signal.aborted]).toEqual([true, true]);
    const cancelled = new Error('opening the e2e session was cancelled');
    guests.offer.gaveUp(cancelled);
    expect(isAbandonedRejection(cancelled)).toBe(true);
  });

  it('cancels an opening still in flight when the body ends, and takes nothing once the attempt settles', async () => {
    const { guests } = attempt();
    const inFlight = guests.offer.session();
    expect(inFlight.signal.aborted).toBe(false);
    await guests.quiesce();
    expect(inFlight.signal.aborted).toBe(true);
    // Opened in the end after all: nobody takes it, so it is its opener's to close.
    expect(inFlight.take(session().session)).toBeUndefined();

    // A teardown hook may still open one, until the attempt settles.
    const inTeardown = session();
    expect(guests.offer.session().take(inTeardown.session)).toBeDefined();
    await guests.settle('passed');
    expect(inTeardown.seen.closed).toBe(1);
    const late = guests.offer.host();
    expect(late.signal.aborted).toBe(true);
    expect(late.take({ close: async () => undefined, release: () => undefined })).toBeUndefined();
  });

  it('waits for an opening it cancelled until that has closed what it opened', async () => {
    const { guests } = attempt();
    const seat = guests.offer.session({ name: 'late', key: 'late' });
    let cancel = (_cause: Error): void => undefined;
    seat.wait!(new Promise<never>((_resolve, reject) => { cancel = reject; }));
    let settled = false;
    const settling = guests.settle('passed').finally(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect([seat.signal.aborted, settled]).toEqual([true, false]);
    // The opening rejects as cancelled once its own cleanup is over: only then is the attempt's.
    cancel(new Error('opening the e2e session was cancelled'));
    expect(await settling).toEqual([]);
  });

  it('gives a cancelled opening the cleanup budget, and names the call that outlasts it', async () => {
    const { guests } = attempt(20);
    guests.offer.session({ name: 'late', key: 'late' }).wait!(new Promise<never>(() => undefined));
    guests.offer.host().wait!(new Promise<never>(() => undefined));
    // An opening that ended in time is not waited for again.
    guests.offer.session().wait!(Promise.resolve());
    expect((await guests.settle('passed')).map((error) => [error.code, error.message])).toEqual([
      ['CLEANUP_TIMEOUT', 'context.create() was cancelled when the test ended, and did not finish closing what it had opened'],
      ['CLEANUP_TIMEOUT', 'launch() was cancelled when the test ended, and did not finish closing what it had opened'],
    ]);
  });

  it('names what did not close in time by the call that opened it', async () => {
    const { guests } = attempt(20);
    const stuck = (): Promise<void> => new Promise<void>(() => undefined);
    guests.offer.session({ name: 'guest', key: 'guest~2' }).take({ ...session().session, close: stuck });
    guests.offer.session().take({ ...session().session, close: stuck });
    guests.offer.host().take({ close: stuck, release: () => undefined });
    expect((await guests.settle('passed')).map((error) => [error.code, error.message])).toEqual([
      ['CLEANUP_TIMEOUT', 'the context "guest" the test made with context.create() did not close'],
      ['CLEANUP_TIMEOUT', 'the session the test opened with host.newSession() did not close'],
      ['CLEANUP_TIMEOUT', 'the host the test opened with launch() did not close'],
    ]);
  });

  it('names a video after its context\'s key, so one made again under a closed one\'s name is no later part of it', async () => {
    const out = mkdtempSync(path.join(tmpdir(), 'e2e-guest-videos-'));
    try {
      const recorded = path.join(out, 'recorded.webm');
      writeFileSync(recorded, 'video');
      const registered: [string, string | undefined][] = [];
      const sink: ArtifactSink = { dir: out, register: (_kind, file, options) => { registered.push([file, options?.actor]); return 'artifact'; }, link: () => 'artifact' };
      const guests = new AttemptGuestSessions(new StepRecorder('test-attempt', { projectRoot: ROOT }), sink, { keep: 'always', videoPrefix: '', cleanupTimeout: 1_000 });
      const first = guests.offer.session({ name: 'guest', key: 'guest' }).take(session().session)!;
      const again = guests.offer.session({ name: 'guest', key: 'guest~2' }).take(session().session)!;
      // A name a part's file had before parts were told apart by `~`.
      const other = guests.offer.session({ name: 'guest-part2', key: 'guest-part2' }).take(session().session)!;
      const video = { path: recorded, startedAt: undefined };
      await first.video(video);
      await again.video(video);
      await other.video(video);
      await first.video(video);
      expect(await guests.settle('passed')).toEqual([]);
      expect(registered).toEqual([['video/guest.webm', 'guest'], ['video/guest~2.webm', 'guest'], ['video/guest-part2.webm', 'guest-part2'], ['video/guest~part2.webm', 'guest']]);
      expect(registered.every(([file]) => existsSync(path.join(out, file)))).toBe(true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('records the steps of a session opened outside every test, and leaves that session alone', async () => {
    const { steps, guests } = attempt();
    const visitor = session(true);
    const visiting = new StepRecorder('visitor', { mirror: guests.offer.visit(visitor.session).progress });
    let finish = (): void => undefined;
    const running = visiting.run('locator', 'locator.waitFor', 'Slow', () => new Promise<void>((resolve) => { finish = resolve; }));
    expect(await guests.abandonRunning()).toEqual([]);
    await guests.settle('passed');
    // Its step is told as cut; the session itself was neither blamed nor closed, and goes on.
    expect(steps.all()[0]).toMatchObject({ actor: 'launch-1', status: 'cancelled' });
    expect(visitor.seen).toEqual({ closed: 0, abandoned: 0 });
    finish();
    await running;
  });

  it('copies a guest session screenshot into the attempt, registers it under the actor and mirrored step, and deduplicates repeated filenames', async () => {
    const srcDir = mkdtempSync(path.join(tmpdir(), 'e2e-guest-src-'));
    try {
      const steps = new StepRecorder('test-attempt', { projectRoot: ROOT });
      const registered: { kind: string; relativePath: string; actor?: string; stepId?: string }[] = [];
      const sink: ArtifactSink = {
        dir: mkdtempSync(path.join(tmpdir(), 'e2e-guest-dst-')),
        register: (kind, relativePath, options) => {
          registered.push({ kind, relativePath, ...(options?.actor === undefined ? {} : { actor: options.actor }), ...(options?.stepId === undefined ? {} : { stepId: options.stepId }) });
          return `test-attempt:artifact:${registered.length - 1}`;
        },
        link: () => 'artifact',
      };
      try {
        const guests = new AttemptGuestSessions(steps, sink, { keep: undefined, videoPrefix: '', cleanupTimeout: 1_000 });
        const guest = guests.offer.session().take(session().session)!;
        const firstPng = path.join(srcDir, 'fake.png');
        writeFileSync(firstPng, Buffer.from('png-one'));
        const theirs = new StepRecorder('guest-attempt', { mirror: guest.progress });
        await theirs.run('app', 'app.screenshot', 'first', async () => {
          await guest.screenshot!({ path: firstPng, relativePath: 'screenshots/fake.png', stepId: theirs.currentStepId });
        });
        writeFileSync(firstPng, Buffer.from('png-two'));
        await theirs.run('app', 'app.screenshot', 'second', async () => {
          await guest.screenshot!({ path: firstPng, relativePath: 'screenshots/fake.png', stepId: theirs.currentStepId });
        });
        expect(await guests.settle('passed')).toEqual([]);
        expect(registered).toEqual([
          { kind: 'screenshot', relativePath: 'screenshots/launch-1-fake.png', actor: 'launch-1', stepId: 'test-attempt:0' },
          { kind: 'screenshot', relativePath: 'screenshots/launch-1-fake-2.png', actor: 'launch-1', stepId: 'test-attempt:1' },
        ]);
        expect(steps.all().map((step) => step.artifacts)).toEqual([['test-attempt:artifact:0'], ['test-attempt:artifact:1']]);
        expect(readFileSync(path.join(sink.dir, 'screenshots/launch-1-fake.png'), 'utf8')).toBe('png-one');
        expect(readFileSync(path.join(sink.dir, 'screenshots/launch-1-fake-2.png'), 'utf8')).toBe('png-two');
        expect(existsSync(path.join(sink.dir, 'screenshots/launch-1-fake.png'))).toBe(true);
      } finally {
        rmSync(sink.dir, { recursive: true, force: true });
      }
    } finally {
      rmSync(srcDir, { recursive: true, force: true });
    }
  });

  it('keeps each failure a close found, with its own code, when the close throws them as one AggregateError', async () => {
    const { guests } = attempt();
    const stuck = new InfrastructureError('CLEANUP_TIMEOUT', 'the browser did not close');
    const lost = new TestError('ACTION_FAILED', 'the video was not written');
    const closing = { ...session().session, close: () => Promise.reject(new AggregateError([stuck, lost], 'closing the session failed')) };
    guests.offer.session().take(closing);
    guests.offer.host().take({ close: () => Promise.reject(new Error('the engine crashed')), release: () => undefined });
    expect((await guests.settle('passed')).map((error) => [error.code, error.message])).toEqual([
      ['CLEANUP_TIMEOUT', 'the browser did not close'],
      ['ACTION_FAILED', 'the video was not written'],
      ['ERROR', 'the engine crashed'],
    ]);
  });

  it('follows a session of another copy of the package, as a project with two installs loads', async () => {
    const { steps, guests } = attempt();
    const ended = new AbortController();
    publishAttempt(
      { attemptId: 'a1', owner: 'suite', testKind: 'test', assertionTimeout: 1_000, budget: new AttemptBudget(ended.signal, new Deadline(1_000)), soft: new SoftFailures(), guests: guests.offer },
      ended.signal,
    );
    try {
      vi.resetModules();
      const copy = { internals: await import('@e2e-dev/core/lib/core/internals'), steps: await import('@e2e-dev/core/lib/run/steps') };
      expect(copy.steps.StepRecorder).not.toBe(StepRecorder);
      const guest = copy.internals.sessionGuest();
      const theirs = new copy.steps.StepRecorder('other-copy', { mirror: guest.mirror });
      expect(guest.attach(session().session)).toBe(true);
      await theirs.run('app', 'app.open', '/from-the-other-copy', async () => undefined);
      expect(steps.all().map((step) => [step.actor, step.label, step.status])).toEqual([['launch-1', '/from-the-other-copy', 'passed']]);
    } finally {
      ended.abort();
    }
  });
});
