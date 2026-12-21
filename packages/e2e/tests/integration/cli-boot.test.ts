import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { createProject, workerFakeConfigSource } from '../helpers/run-project.ts';

const execFileAsync = promisify(execFile);
const CLI = fileURLToPath(new URL('../../dist/cli/bin.js', import.meta.url));
const VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

function withoutPeer(peer: string): string[] {
  const hook = `import { registerHooks } from 'node:module';
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '${peer}' || specifier.startsWith('${peer}/')) {
      const error = new Error("Cannot find package '${peer}' imported from " + context.parentURL);
      error.code = 'ERR_MODULE_NOT_FOUND';
      throw error;
    }
    return next(specifier, context);
  },
});`;
  return ['--import', `data:text/javascript,${encodeURIComponent(hook)}`];
}

const WITHOUT_AI = withoutPeer('ai');

describe('CLI version flags', () => {
  const hook = [
    "import { registerHooks } from 'node:module';",
    'registerHooks({',
    '  load(url, context, next) {',
    "    if (url.endsWith('/dist/cli/index.js')) process.stderr.write('CLI loaded');",
    '    return next(url, context);',
    '  },',
    '});',
  ].join('\n');
  const traceCli = ['--import', `data:text/javascript,${encodeURIComponent(hook)}`];

  it.each(['--version', '-v'])('prints %s without loading the command registry', async (flag) => {
    const { stdout, stderr } = await execFileAsync(process.execPath, [...traceCli, CLI, flag]);
    expect(stdout).toBe(`${VERSION}\n`);
    expect(stderr).toBe('');
  });

  it.each([['run', '--version'], ['--version', '--help'], ['-v', '--help']])('lets the CLI parse %s %s', async (...args) => {
    const { stdout, stderr } = await execFileAsync(process.execPath, [...traceCli, CLI, ...args]);
    expect(stdout).toBe(`${VERSION}\n`);
    expect(stderr).toBe('CLI loaded');
  });

  it.each(['--version', '-v'])('rejects %s on an unsupported runtime', async (flag) => {
    const preload = "Object.defineProperty(process.versions, 'node', { value: '20.0.0' });";
    await expect(execFileAsync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, CLI, flag])).rejects.toMatchObject({
      code: 2,
      stdout: '',
      stderr: expect.stringContaining('this is Node.js 20.0.0'),
    });
  });
});

describe('the CLI without the ai package', () => {
  it('answers --version and --help', async () => {
    const script = "await import('ai').then(() => process.stdout.write('resolved'), (error) => process.stdout.write(error.code));";
    const { stdout } = await execFileAsync(process.execPath, [...WITHOUT_AI, '--input-type=module', '-e', script]);
    expect(stdout).toBe('ERR_MODULE_NOT_FOUND');
    const version = await execFileAsync(process.execPath, [...WITHOUT_AI, CLI, '--version']);
    expect(version.stdout.trim()).toBe(VERSION);
    const help = await execFileAsync(process.execPath, [...WITHOUT_AI, CLI, '--help']);
    expect(help.stdout).toContain('init');
  });
});

it('loads the recorder without resolving a second copy of core', async () => {
  await execFileAsync(process.execPath, [
    ...withoutPeer('@e2e-dev/core'), '--input-type=module', '-e', "await import('@e2e-dev/otel')",
  ]);
});

it('distinguishes a missing recorder from a missing dependency when tracing is requested', async () => {
  const project = createProject({
    'e2e.config.ts': workerFakeConfigSource(1),
    'tests/ok.e2e.ts': "import { test } from 'e2e'; test('ok', async () => {});",
  });
  try {
    const args = [...withoutPeer('@e2e-dev/otel'), CLI, 'run'];
    const options = { cwd: project.dir, env: { ...process.env, CI: '', NO_COLOR: '1' } };
    await execFileAsync(process.execPath, args, options);
    await expect(execFileAsync(process.execPath, [...args, '--ai-trace'], options)).rejects.toMatchObject({
      code: 2,
      stdout: expect.stringContaining('npm install -D @e2e-dev/otel ai@^7.1.4'),
    });
    await expect(execFileAsync(process.execPath, [...WITHOUT_AI, CLI, 'run', '--ai-trace'], options)).rejects.toMatchObject({
      code: 2,
      stdout: expect.stringContaining('Install ai@^7.1.4, which @e2e-dev/otel needs.'),
    });
  } finally {
    project.cleanup();
  }
});

const DEFERRED_STARTUP_MODULES = [
  '/dist/run/runner.js',
  '/dist/config/load.js',
  '/dist/telemetry/events.js',
  '/dist/cli/feedback.js',
  '/dist/cli/telemetry.js',
  '/dist/cli/signals.js',
  '/dist/run/step-socket.js',
] as const;

it.each([['--version'], ['--help'], ['list', '--help']])('boots %j without deferred command or runner modules', async (...args) => {
  const hook = [
    "import { registerHooks } from 'node:module';",
    `const forbidden = ${JSON.stringify(DEFERRED_STARTUP_MODULES)};`,
    'registerHooks({',
    '  load(url, context, next) {',
    '    const match = forbidden.find((suffix) => url.endsWith(suffix));',
    '    if (match !== undefined) throw new Error(`${match} loaded during CLI startup`);',
    '    return next(url, context);',
    '  },',
    '});',
  ].join('\n');
  const { stdout, stderr } = await execFileAsync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(hook)}`, CLI, ...args]);
  expect(stdout).not.toBe('');
  expect(stderr).toBe('');
});
