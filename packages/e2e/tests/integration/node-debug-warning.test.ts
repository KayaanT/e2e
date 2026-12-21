import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createProject, type FixtureProject } from '../helpers/run-project.ts';

const CLI = fileURLToPath(new URL('../../dist/cli/bin.js', import.meta.url));
const projects: FixtureProject[] = [];

const WARN = ['--input-type=module', '-e', `import { warnOfNodeDebug } from ${JSON.stringify(new URL('../../dist/run/node-debug.js', import.meta.url).href)};\nwarnOfNodeDebug();`];

afterEach(() => {
  for (const project of projects.splice(0)) project.cleanup();
});

const CONFIG = `import type { E2EConfig } from 'e2e';
import { createFakeEngine, FAKE_APP } from '../../helpers/fake-engine.ts';

export default {
  tests: 'tests/**/*.e2e.ts',
  targets: [{ name: 'fake', engine: createFakeEngine({ storage: true }).engine, app: FAKE_APP }],
  workers: 2,
  cache: 'off',
} satisfies E2EConfig;
`;

const suite = (title: string) => `import { test } from 'e2e';\ntest('${title}', async ({ app }) => {\n  await app.open();\n});\n`;

function runWith(value: string | undefined): { exitCode: number | null; warnings: string[] } {
  const project = createProject({ 'e2e.config.ts': CONFIG, 'tests/a.e2e.ts': suite('a'), 'tests/b.e2e.ts': suite('b') });
  projects.push(project);
  const env: NodeJS.ProcessEnv = { ...process.env, CI: '', NO_COLOR: '1', E2E_TELEMETRY_DISABLED: '1' };
  delete env['NODE_DEBUG'];
  if (value !== undefined) env['NODE_DEBUG'] = value;
  const result = spawnSync(process.execPath, [CLI, 'run'], { cwd: project.dir, env, encoding: 'utf8', timeout: 90_000, maxBuffer: 256 * 1024 * 1024 });
  expect(result.error).toBeUndefined();
  const warnings = `${result.stdout}\n${result.stderr}`.split('\n').filter((line) => line.startsWith('e2e:') && line.includes('NODE_DEBUG'));
  return { exitCode: result.status, warnings };
}

function warningsIn(result: { stdout: string; stderr: string }): string[] {
  return `${result.stdout}\n${result.stderr}`.split('\n').filter((line) => line.startsWith('e2e:') && line.includes('NODE_DEBUG'));
}

function warningsOf(args: string[], value: string | undefined, extraEnv: NodeJS.ProcessEnv = {}): string[] {
  const project = createProject({ 'tests/none.e2e.ts': '' });
  projects.push(project);
  const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv, CI: '', NO_COLOR: '1', E2E_TELEMETRY_DISABLED: '1' };
  delete env['NODE_DEBUG'];
  if (value !== undefined) env['NODE_DEBUG'] = value;
  const result = spawnSync(process.execPath, args, { cwd: project.dir, env, input: '', encoding: 'utf8', timeout: 60_000, maxBuffer: 256 * 1024 * 1024 });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return warningsIn(result);
}

describe('NODE_DEBUG outside e2e run', () => {
  it.each([['child_process', 1], [undefined, 0]] as const)('e2e mcp warns %s: %i time(s)', (value, count) => {
    const warnings = warningsOf([CLI, 'mcp'], value);
    const warning = expect.stringContaining(`NODE_DEBUG=${String(value)}`);
    expect(warnings).toEqual(count > 0 ? [warning] : []);
  });

  it('redacts a known provider key in the warning e2e mcp writes to stderr', () => {
    const key = 'synthetic-warning-marker-for-redaction';
    const warnings = warningsOf([CLI, 'mcp'], 'net,' + key, { OPENAI_API_KEY: key });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('NODE_DEBUG=net,<secret:OPENAI_API_KEY>');
    expect(warnings[0]).not.toContain(key);
  });
});

describe('NODE_DEBUG that prints credentials', () => {
  it.each(['child_process', '*'])('warns once and still runs e2e run on two workers with NODE_DEBUG=%s', (value) => {
    const { exitCode, warnings } = runWith(value);
    expect(exitCode).toBe(0);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`NODE_DEBUG=${value}`);
  });

  it('says nothing in e2e run on two workers without NODE_DEBUG', () => {
    const { exitCode, warnings } = runWith(undefined);
    expect(exitCode).toBe(0);
    expect(warnings).toEqual([]);
  });

  it.each(['child_process', 'net', 'CHILD_PROCESS', 'http,child_process', 'chi*', '*'])('warns once with NODE_DEBUG=%s', (value) => {
    const warnings = warningsOf(WARN, value);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`NODE_DEBUG=${value}`);
    expect(warnings[0]).toMatch(/environment|credential|key/i);
  });

  it.each([undefined, '', 'http', 'fetch,undici', ' child_process', 'child-process', 'n*t2'])('says nothing with NODE_DEBUG=%s', (value) => {
    expect(warningsOf(WARN, value)).toEqual([]);
  });
});
