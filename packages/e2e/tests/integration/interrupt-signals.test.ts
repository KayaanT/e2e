import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Report1Document } from '../../src/report/build.ts';
import { startFixtureApp } from '../helpers/fixture-app.ts';
import { freePort } from '../helpers/free-port.ts';
import { createProject } from '../helpers/run-project.ts';

const PACKAGE_ROOT = path.resolve(fileURLToPath(import.meta.url), '..', '..', '..');
const CLI = path.join(PACKAGE_ROOT, 'dist', 'cli', 'bin.js');

const CLEANUP_TIMEOUT_MS = 5_000;

const LOG_HELPER =
  "const log = (line) => appendFileSync(process.env.SIGNAL_LOG, process.pid + ' ' + line + '\\n');";

function config(
  app = '',
  disposal = `log(options.reuseSignal === undefined || options.reuseSignal.aborted ? 'dispose.final' : 'dispose.reusable');
        await new Promise((resolve) => setImmediate(resolve));`,
  close = '',
): string {
  return `import { appendFileSync } from 'node:fs';
import type { E2EConfig } from 'e2e';
import { defineEngine } from 'e2e/engine';

${LOG_HELPER}
const node = { ref: { id: 'n1', revision: '' }, role: 'button', name: 'Go', states: { hidden: false } };

export default {
  tests: 'tests/**/*.e2e.ts',
  targets: [{ name: 'fake', engine: defineEngine({
    name: 'signal-fake',
    version: '1.0.0',
    platform: 'ios',
    async provision() {
      log('prepare');
      return { async dispose() { log('finish'); } };
    },
    async start() {
      log('start');
      return {
        async launch() {
          log('open');
          return {
            async observe() { return { location: 'app://fake/Home', root: node, viewport: { width: 1280, height: 720 } }; },
            async locate() { return [node]; },
            async dispose() { log('close'); ${close} },
          };
        },
        async dispose(options) { log('dispose'); ${disposal}
          log('dispose.end'); },
      };
    },
  }), ${app} }],
  timeout: 60_000,
  cleanupTimeout: ${CLEANUP_TIMEOUT_MS},
  workers: 1,
  cache: 'off',
} satisfies E2EConfig;
`;
}

const STUCK_SERVICE = `const { appendFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
${LOG_HELPER}
process.on('SIGTERM', () => {});
if (process.argv[2] === 'child') {
  log('service.child');
} else {
  log('service.start');
  spawn(process.execPath, [__filename, 'child'], { stdio: 'ignore', env: process.env });
}
setInterval(() => {}, 1000);
`;

const STUCK_APP_COMMAND = `app: { url: 'http://127.0.0.1:1/', command: {
    executable: process.execPath,
    args: ['service.cjs'],
    env: { SIGNAL_LOG: process.env.SIGNAL_LOG! },
    startupTimeout: 600_000,
    shutdownTimeout: 600_000,
  } },`;

const SLEEPING_TEST = `import { appendFileSync } from 'node:fs';
import { test } from 'e2e';

${LOG_HELPER}

test('sleeps until interrupted', async () => {
  log('test.start');
  await new Promise((resolve) => setTimeout(resolve, 600_000));
});
`;

const SLOW_TEARDOWN_TEST = `import { appendFileSync } from 'node:fs';
import { test } from 'e2e';

${LOG_HELPER}

test.afterEach(async () => {
  log('afterEach.start');
  await new Promise((resolve) => setTimeout(resolve, 600_000));
});

test('sleeps until interrupted', async () => {
  log('test.start');
  await new Promise((resolve) => setTimeout(resolve, 600_000));
});
`;

function webProject(appUrl: string): Fixture {
  return {
    files: {
      'e2e.config.ts': `import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';

export default {
  tests: 'tests/**/*.e2e.ts',
  targets: [{ name: 'web', engine: web(), app: { url: ${JSON.stringify(appUrl)} } }],
  timeout: 60_000,
  cleanupTimeout: ${CLEANUP_TIMEOUT_MS},
  workers: 1,
  cache: 'off',
} satisfies E2EConfig;
`,
      'tests/sleep.e2e.ts': `import { appendFileSync } from 'node:fs';
import { test } from 'e2e';

${LOG_HELPER}

test.afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  log('afterEach.end');
});

test('sleeps until interrupted', async ({ screen }) => {
  await screen.navigate('/');
  log('test.start');
  await new Promise((resolve) => setTimeout(resolve, 600_000));
});
`,
    },
    until: 'test.start',
  };
}

interface RunningCli {
  readonly child: ChildProcess;
  readonly projectDir: string;
  readonly workerPid: number;
  readonly exit: Promise<number | null>;
  events(): string[];
  pids(event: string): number[];
  output(): string;
  signalGroup(signal: NodeJS.Signals): void;
}

interface Fixture {
  readonly files: Record<string, string>;
  readonly until: string;
}

function sleepingProject(testSource: string): Fixture {
  return { files: { 'e2e.config.ts': config(), 'tests/sleep.e2e.ts': testSource }, until: 'test.start' };
}

async function withRunningCli(fixture: Fixture, body: (run: RunningCli) => Promise<void>): Promise<void> {
  const project = createProject(fixture.files);
  const logPath = path.join(project.dir, 'signals.log');
  const chunks: string[] = [];
  const child = spawn(process.execPath, [CLI, 'run'], {
    cwd: project.dir,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, SIGNAL_LOG: logPath, CI: '' },
  });
  child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
  child.stderr?.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
  const exit = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
  });
  const lines = (): string[] =>
    existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean) : [];
  const run: RunningCli = {
    child,
    projectDir: project.dir,
    get workerPid() {
      const line = lines().find((entry) => entry.endsWith(' test.start'));
      if (line === undefined) throw new Error('the test never started');
      return Number.parseInt(line.split(' ')[0]!, 10);
    },
    exit,
    events: () => lines().map((line) => line.split(' ').slice(1).join(' ')),
    pids: (event) =>
      lines()
        .filter((line) => line.endsWith(` ${event}`))
        .map((line) => Number.parseInt(line.split(' ')[0]!, 10)),
    output: () => chunks.join(''),
    signalGroup: (signal) => {
      if (child.pid === undefined) throw new Error('child has no pid');
      process.kill(-child.pid, signal);
    },
  };
  try {
    await waitFor(() => run.events().includes(fixture.until), 25_000, `the fixture to log ${fixture.until}`);
    await body(run);
  } finally {
    try {
      run.signalGroup('SIGKILL');
    } catch {
    }
    project.cleanup();
  }
}

async function waitFor(predicate: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('interrupt signals against the CLI', () => {
  it(
    'one Ctrl-C ends a sleeping test at once, disposes the engine, and exits 130',
    () =>
      withRunningCli(sleepingProject(SLEEPING_TEST), async (run) => {
        const interruptedAt = Date.now();
        run.signalGroup('SIGINT');
        const code = await run.exit;
        const elapsed = Date.now() - interruptedAt;

        expect(code).toBe(130);
        expect(elapsed).toBeLessThan(20_000);
        expect(run.events()).toEqual(['prepare', 'start', 'open', 'test.start', 'close', 'dispose', 'dispose.final', 'dispose.end', 'finish']);
        expect(run.output()).toContain('interrupted: stopping the running test');
        expect(alive(run.workerPid)).toBe(false);
      }),
    60_000,
  );

  it('runs afterAll within its cleanup budget after an interrupt', async () => {
    const file = `${SLEEPING_TEST}
test.afterAll(() => log('afterAll.end'));
`;
    await withRunningCli(sleepingProject(file), async (run) => {
      run.signalGroup('SIGINT');
      expect(await run.exit, run.output()).toBe(130);
      expect(run.events()).toContain('afterAll.end');
      const report = JSON.parse(readFileSync(path.join(run.projectDir, '.e2e', 'report.json'), 'utf8')) as Report1Document;
      expect(report.run.errors).toEqual([]);
    });
  }, 60_000);

  it('one Ctrl-C while the worker imports a setup file reports the setup test unstarted, not failed', () =>
    withRunningCli({
      files: {
        'e2e.config.ts': config(),
        'tests/auth.e2e.ts': `import { appendFileSync } from 'node:fs';
import { test } from 'e2e';

${LOG_HELPER}

if (process.send) {
  log('import.start');
  await new Promise((resolve) => process.on('message', (message) => {
    if (message?.type === 'interrupt') resolve(undefined);
  }));
}

test.setup('sign in', { sessions: ['account'] }, async () => {
  log('setup.start');
});

test('profile', { session: 'account' }, async () => {});
`,
      },
      until: 'import.start',
    }, async (run) => {
      run.signalGroup('SIGINT');
      expect(await run.exit, run.output()).toBe(130);
      const report = JSON.parse(readFileSync(path.join(run.projectDir, '.e2e', 'report.json'), 'utf8')) as Report1Document;
      const unstarted = { cause: 'infrastructure-unavailable', reason: 'run interrupted before execution' };
      expect(report.run.results.map((result) => [result.titlePath.at(-1), result.status, result.attempts.length, result.skip])).toEqual([
        ['sign in', 'skipped', 0, unstarted],
        ['profile', 'skipped', 0, unstarted],
      ]);
      expect(run.events()).not.toContain('setup.start');
    }), 60_000);

  it(
    'one Ctrl-C still runs afterEach when timeout plus cleanupTimeout is longer than a timer can wait',
    () =>
      withRunningCli({
        files: {
          'e2e.config.ts': config().replace('timeout: 60_000', 'timeout: 2_147_483_647'),
          'tests/sleep.e2e.ts': `import { appendFileSync } from 'node:fs';
import { test } from 'e2e';

${LOG_HELPER}

test.afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 500));
  log('afterEach.end');
});

test('sleeps until interrupted', async () => {
  log('test.start');
  await new Promise((resolve) => setTimeout(resolve, 600_000));
});
`,
        },
        until: 'test.start',
      }, async (run) => {
        run.signalGroup('SIGINT');

        expect(await run.exit, run.output()).toBe(130);
        expect(run.events()).toEqual(['prepare', 'start', 'open', 'test.start', 'afterEach.end', 'close', 'dispose', 'dispose.final', 'dispose.end', 'finish']);
        expect(run.output()).not.toContain('TimeoutOverflowWarning');
      }),
    60_000,
  );

  it(
    'Ctrl-C still exits 130 when the managed app exits during graceful attempt teardown',
    async () => {
      const port = await freePort();
      await withRunningCli({
        files: {
          'e2e.config.ts': config(`app: { url: 'http://127.0.0.1:${port}', command: {
    executable: process.execPath,
    args: ['service.cjs', '${port}'],
    env: { SIGNAL_LOG: process.env.SIGNAL_LOG! },
  } },`, undefined, `
      const { existsSync, writeFileSync } = await import('node:fs');
      writeFileSync('exit-now', 'requested');
      log('close.waiting');
      while (!existsSync('close.release')) await new Promise((resolve) => setTimeout(resolve, 10));`),
          'service.cjs': `const { appendFileSync, existsSync } = require('node:fs');
${LOG_HELPER}
require('node:http').createServer((_request, response) => response.end('ready'))
  .listen(Number(process.argv[2]), '127.0.0.1', () => log('service.ready'));
setInterval(() => {
  if (!existsSync('exit-now')) return;
  log('service.exit');
  process.exit(23);
}, 10);
`,
          'tests/sleep.e2e.ts': SLEEPING_TEST,
        },
        until: 'test.start',
      }, async (run) => {
        const [servicePid] = run.pids('service.ready');
        if (servicePid === undefined) throw new Error('the service never became ready');
        try {
          expect(alive(servicePid)).toBe(true);

          run.child.kill('SIGINT');
          await waitFor(() => run.events().includes('close.waiting'), 10_000, 'attempt teardown to request the app exit');
          await waitFor(() => !alive(servicePid), 10_000, 'the managed app to exit during attempt teardown');
          writeFileSync(path.join(run.projectDir, 'close.release'), 'released');

          expect(await run.exit, run.output()).toBe(130);
          const report = JSON.parse(readFileSync(path.join(run.projectDir, '.e2e', 'report.json'), 'utf8')) as Report1Document;
          expect(report.run.errors, run.output()).toEqual([]);
          expect(report.run.results.map((result) => result.status)).toEqual(['interrupted']);
          expect(run.output()).not.toContain('APP_UNREACHABLE');
          expect(run.events()).toContain('service.exit');
          expect(run.events()).toContain('dispose.end');
        } finally {
          try {
            process.kill(-servicePid, 'SIGKILL');
          } catch {}
        }
      });
    },
    60_000,
  );

  it(
    'one Ctrl-C with a browser open in the worker reports the running test interrupted with its attempt, not a worker exit',
    async () => {
      const app = await startFixtureApp();
      try {
        await withRunningCli(webProject(app.url), async (run) => {
          run.signalGroup('SIGINT');
          const code = await run.exit;

          expect(code, run.output()).toBe(130);
          expect(run.output()).not.toContain('WORKER_EXIT');
          const { run: report } = JSON.parse(readFileSync(path.join(run.projectDir, '.e2e', 'report.json'), 'utf8')) as {
            run: { results: { status: string; attempts: unknown[] }[]; errors: { code: string }[] };
          };
          expect(report.errors.map((error) => error.code)).toEqual([]);
          expect(report.results.map((result) => [result.status, result.attempts.length])).toEqual([['interrupted', 1]]);
          expect(run.events()).toEqual(['test.start', 'afterEach.end']);
          expect(alive(run.workerPid)).toBe(false);
        });
      } finally {
        await app.close();
      }
    },
    60_000,
  );

  it(
    'a second Ctrl-C forces the worker to dispose now and still exits 130 with a report',
    () =>
      withRunningCli(sleepingProject(SLOW_TEARDOWN_TEST), async (run) => {
        run.signalGroup('SIGINT');
        await waitFor(() => run.events().includes('afterEach.start'), 10_000, 'the afterEach hook to start');
        const forcedAt = Date.now();
        run.signalGroup('SIGINT');
        const code = await run.exit;

        expect(code).toBe(130);
        expect(Date.now() - forcedAt).toBeLessThan(CLEANUP_TIMEOUT_MS - 1_000);
        expect(run.output()).toContain('interrupted again');
        expect(existsSync(path.join(run.projectDir, '.e2e', 'report.json'))).toBe(true);
        const pid = run.workerPid;
        await waitFor(() => !alive(pid), CLEANUP_TIMEOUT_MS + 5_000, 'the worker to exit');
        expect(run.events().filter((event) => event.startsWith('dispose'))).toEqual(['dispose', 'dispose.final', 'dispose.end']);
        expect(run.events().filter((event) => event === 'finish')).toEqual(['finish']);
      }),
    60_000,
  );

  it(
    'a worker whose runner is killed disposes its engine and exits on its own',
    () =>
      withRunningCli(sleepingProject(SLEEPING_TEST), async (run) => {
        const pid = run.workerPid;
        expect(alive(pid)).toBe(true);
        run.child.kill('SIGKILL');
        await run.exit;

        await waitFor(() => !alive(pid), CLEANUP_TIMEOUT_MS + 5_000, 'the orphaned worker to exit');
        expect(run.events().filter((event) => event.startsWith('dispose'))).toEqual(['dispose', 'dispose.final', 'dispose.end']);
      }),
    60_000,
  );

  it(
    'disposes the engine on disconnect with a worker teardown error still awaiting delivery',
    () => withRunningCli({
      files: {
        'e2e.config.ts': config(),
        'tests/teardown.e2e.ts': `import { appendFileSync } from 'node:fs';
import { test as base } from 'e2e';
${LOG_HELPER}

const test = base.extend({
  resource: [async ({}, use) => {
    await use(1);
    // Model a send whose callback is never invoked after the runner goes away.
    const send = process.send.bind(process);
    process.send = (message, ...args) => {
      if (message.type !== 'cleanup-error') return send(message, ...args);
      log('delivery.pending');
      return true;
    };
    throw new Error('failed to release the worker fixture');
  }, { scope: 'worker' }],
});

test('uses the resource', ({ resource }) => log('test.start'));
`,
      },
      until: 'delivery.pending',
    }, async (run) => {
      const pid = run.workerPid;
      run.child.kill('SIGKILL');
      await run.exit;
      await waitFor(() => !alive(pid), CLEANUP_TIMEOUT_MS + 5_000, 'the worker to exit after losing the runner');
      expect(run.events().filter((event) => event.startsWith('dispose'))).toEqual(['dispose', 'dispose.final', 'dispose.end']);
    }),
    60_000,
  );

  it(
    'a worker whose runner is killed closes a cross-target guest before exiting',
    () => withRunningCli({
      files: {
        'guest.ts': config(),
        'e2e.config.ts': `import guest from './guest.ts';
import { stubEngine } from '../../helpers/fake-engine.ts';
export default { ...guest, targets: [{ name: 'main', engine: stubEngine('site') }, ...guest.targets] };`,
        'tests/sleep.e2e.ts': `import { appendFileSync } from 'node:fs';
import { test } from 'e2e';
${LOG_HELPER}
test.afterEach(() => new Promise(() => {}));
test('holds a guest', { targets: ['main'] }, async ({ launch }) => {
  await launch({ name: 'buyer', target: 'fake' });
  log('test.start');
  await new Promise(() => {});
});`,
      },
      until: 'test.start',
    }, async (run) => {
      const pid = run.workerPid;
      run.child.kill('SIGKILL');
      await run.exit;
      await waitFor(() => !alive(pid), CLEANUP_TIMEOUT_MS + 5_000, 'the orphaned worker to exit');
      const events = run.events();
      expect(events.slice(events.indexOf('test.start') + 1)).toEqual(['close', 'dispose', 'dispose.final', 'dispose.end', 'finish']);
    }),
    60_000,
  );

  it(
    'a parent disconnect revokes reuse during pending disposal without invoking it twice',
    () => withRunningCli({
      files: {
        'e2e.config.ts': config('', `
        if (options.reuseSignal === undefined || options.reuseSignal.aborted) throw new Error('reuse permission missing');
        log('dispose.reusable');
        await new Promise((resolve) => options.reuseSignal.addEventListener('abort', resolve, { once: true }));
        log('dispose.revoked');`),
        'tests/a.e2e.ts': `import { appendFileSync } from 'node:fs';
import { test } from 'e2e';
${LOG_HELPER}
test('fails before replacement', () => { log('test.start'); throw new Error('replace worker'); });`,
        'tests/b.e2e.ts': "import { test } from 'e2e'; test('queued', () => {});",
      },
      until: 'dispose.reusable',
    }, async (run) => {
      const pid = run.workerPid;
      run.child.kill('SIGKILL');
      await run.exit;
      await waitFor(() => !alive(pid), CLEANUP_TIMEOUT_MS + 5_000, 'the retired worker to exit');
      expect(run.events().filter((event) => event.startsWith('dispose'))).toEqual([
        'dispose', 'dispose.reusable', 'dispose.revoked', 'dispose.end',
      ]);
    }),
    60_000,
  );

  it(
    'a third Ctrl-C during app command startup exits at once and takes the command process group with it',
    () =>
      withRunningCli(
        {
          files: {
            'e2e.config.ts': config(STUCK_APP_COMMAND),
            'service.cjs': STUCK_SERVICE,
            'tests/sleep.e2e.ts': SLEEPING_TEST,
          },
          until: 'service.child',
        },
        async (run) => {
          const [servicePid] = run.pids('service.start');
          const [grandchildPid] = run.pids('service.child');
          if (servicePid === undefined || grandchildPid === undefined) throw new Error('the service never started');
          try {
            expect(alive(servicePid)).toBe(true);
            expect(alive(grandchildPid)).toBe(true);

            run.signalGroup('SIGINT');
            await waitFor(() => run.output().includes('interrupted'), 10_000, 'the interrupt notice');
            expect(alive(servicePid)).toBe(true);
            run.signalGroup('SIGINT');
            await waitFor(() => run.output().includes('interrupted again'), 10_000, 'the force notice');
            const forcedExitAt = Date.now();
            run.signalGroup('SIGINT');
            const code = await run.exit;

            expect(code).toBe(130);
            expect(Date.now() - forcedExitAt).toBeLessThan(5_000);
            await waitFor(() => !alive(servicePid) && !alive(grandchildPid), 5_000, 'the service group to die');
          } finally {
            for (const pid of [servicePid, grandchildPid]) {
              try {
                process.kill(pid, 'SIGKILL');
              } catch {
              }
            }
          }
        },
      ),
    60_000,
  );

  it(
    'a serial member keeps its failed attempt time in Markdown and JUnit when Ctrl-C cuts the retry',
    () =>
      withRunningCli(
        {
          files: {
            'e2e.config.ts': config().replace('workers: 1,', "workers: 1, reporters: ['markdown', 'junit'],"),
            'tests/serial.e2e.ts': `import { appendFileSync, readFileSync } from 'node:fs';
import { test, expect } from 'e2e';
${LOG_HELPER}
test.describe('flow', { serial: true, retries: 1 }, () => {
  test.beforeEach(async () => {
    if (readFileSync(process.env.SIGNAL_LOG!, 'utf8').includes(' verdict.done')) {
      log('retry.start');
      await expect.poll(() => false, { timeout: 600_000 }).toBe(true);
    }
  });
  test('fails', async () => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    log('verdict.done');
    expect(true).toBe(false);
  });
});
`,
          },
          until: 'retry.start',
        },
        async (run) => {
          run.signalGroup('SIGINT');
          expect(await run.exit).toBe(130);

          const report = JSON.parse(readFileSync(path.join(run.projectDir, '.e2e', 'report.json'), 'utf8')) as Report1Document;
          const [failed, interrupted] = report.run.serialGroups[0]!.attempts;
          expect(interrupted?.status).toBe('interrupted');
          expect(report.run.results[0]!.status).toBe('failed');
          const durationMs = failed!.members[0]!.durationMs;
          expect(durationMs).toBeGreaterThanOrEqual(190);
          expect(readFileSync(path.join(run.projectDir, '.e2e', 'junit.xml'), 'utf8')).toContain(`time="${(durationMs / 1000).toFixed(3)}"`);
          expect(readFileSync(path.join(run.projectDir, '.e2e', 'summary.md'), 'utf8')).toContain(
            durationMs < 1000 ? `${Math.round(durationMs)}ms` : `${(durationMs / 1000).toFixed(1)}s`,
          );
        },
      ),
    60_000,
  );
});
