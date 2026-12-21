import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { web } from '@e2e-dev/web';
import type { ListOptions, ListedPair, ListResult, RunOptions, RunOutcome } from '../../src/run/runner.ts';
import type { E2EConfig } from '../../src/index.ts';
import { createFakeEngine, FAKE_APP, type FakeEngineBehavior } from './fake-engine.ts';
import type { ScriptedNode } from './scripted-scene.ts';

export type { RunOptions, RunOutcome };

const builtRunnerModule = '../../dist/run/runner.js';
const { list, run } = (await import(builtRunnerModule)) as typeof import('../../src/run/runner.ts');

const PACKAGE_ROOT = path.resolve(fileURLToPath(import.meta.url), '..', '..', '..');
const TMP_ROOT = path.join(PACKAGE_ROOT, 'tests', 'tmp-projects');

type Target = NonNullable<E2EConfig['targets']>[number];

export function webTarget(name: string, url: string): Target {
  return { name, engine: web() as unknown as NonNullable<Target['engine']>, app: { url } };
}

export function counterTarget(name: string, behavior: Omit<FakeEngineBehavior, 'scene'> = {}): Target {
  const { engine } = createFakeEngine({
    ...behavior,
    scene: () => {
      const counter: ScriptedNode = { id: 'count', role: 'status', name: 'Counter', text: '0' };

      return [
        {
          id: 'increment',
          role: 'button',
          name: 'Increment',
          text: 'Increment',
          on: (action) => {
            if (action.kind === 'tap') {
              counter.text = String(Number(counter.text) + 1);
            }
          },
        },
        counter,
      ];
    },
  });

  return { name, engine, app: FAKE_APP };
}

function defaultTargets(appUrl: string | undefined): NonNullable<E2EConfig['targets']> {
  if (appUrl === undefined) return [{ name: 'fake', engine: createFakeEngine({ storage: true }).engine, app: FAKE_APP }];
  return [webTarget('web', appUrl)];
}

function fixtureEnv(appUrl: string | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CI: '' };
  delete env['APP_URL'];
  return appUrl === undefined ? env : { ...env, APP_URL: appUrl };
}

export interface FixtureProject {
  readonly dir: string;
  cleanup(): void;
}

export function createProject(files: Readonly<Record<string, string>>): FixtureProject {
  const dir = path.join(TMP_ROOT, `p-${randomBytes(6).toString('hex')}`);
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(dir, relative);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, 'utf8');
  }
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? filesUnder(file) : [file];
  });
}

export function contentsUnder(dir: string): [string, string][] {
  return filesUnder(dir).map((file) => [file, readFileSync(file).toString('latin1')]);
}

export interface RunProjectOptions {
  appUrl?: string;
  config?: Partial<E2EConfig>;
  runOptions?: Partial<RunOptions>;
}

export async function runProject(
  files: Readonly<Record<string, string>>,
  options: RunProjectOptions,
): Promise<{ outcome: RunOutcome; project: FixtureProject }> {
  const project = createProject(files);
  return { outcome: await runExisting(project, options), project };
}

export async function runExisting(
  project: FixtureProject,
  options: RunProjectOptions,
): Promise<RunOutcome> {
  return run({
    cwd: project.dir,
    rawConfig: { targets: defaultTargets(options.appUrl), ...options.config },
    env: fixtureEnv(options.appUrl),
    quiet: true,
    ...options.runOptions,
  });
}

export async function listProject(
  files: Readonly<Record<string, string>>,
  options: RunProjectOptions & { listOptions?: Partial<ListOptions> },
): Promise<{
  pairs: readonly ListedPair[];
  unmatched: readonly string[];
  targets: readonly string[];
  project: FixtureProject;
}> {
  const project = createProject(files);
  const listed = await list({
    cwd: project.dir,
    config: { targets: defaultTargets(options.appUrl), ...options.config },
    env: fixtureEnv(options.appUrl),
    ...options.listOptions,
  });
  return { ...listed, project };
}

export async function listExisting(project: FixtureProject, options: Partial<ListOptions> = {}): Promise<ListResult> {
  return list({ cwd: project.dir, env: fixtureEnv(undefined), ...options });
}

export function workerConfigSource(workers: number, extra = ''): string {
  return `import type { E2EConfig } from 'e2e';
import { web } from '@e2e-dev/web';

export default {
  targets: [{ name: 'web', engine: web(), app: { url: process.env.APP_URL! } }],
  workers: ${workers},${extra}
} satisfies E2EConfig;
`;
}

export function workerFakeConfigSource(workers: number, extra = ''): string {
  return `import type { E2EConfig } from 'e2e';
import { createFakeEngine, FAKE_APP } from '../../helpers/fake-engine.ts';

export default {
  targets: [{ name: 'fake', engine: createFakeEngine({ storage: true }).engine, app: FAKE_APP }],
  workers: ${workers},${extra}
} satisfies E2EConfig;
`;
}

export async function runProjectWithConfigFile(
  files: Readonly<Record<string, string>>,
  options: RunProjectOptions & { configSource: string },
): Promise<{ outcome: RunOutcome; project: FixtureProject }> {
  const project = createProject({ ...files, 'e2e.config.ts': options.configSource });
  return { outcome: await runExistingWithConfigFile(project, options), project };
}

export async function runExistingWithConfigFile(
  project: FixtureProject,
  options: Omit<RunProjectOptions, 'config'>,
): Promise<RunOutcome> {
  const previousAppUrl = process.env['APP_URL'];
  if (options.appUrl !== undefined) process.env['APP_URL'] = options.appUrl;
  try {
    return await run({
      cwd: project.dir,
      env: fixtureEnv(options.appUrl),
      quiet: true,
      ...options.runOptions,
    });
  } finally {
    if (previousAppUrl === undefined) delete process.env['APP_URL'];
    else process.env['APP_URL'] = previousAppUrl;
  }
}

export function resultByTitle(outcome: RunOutcome, title: string, repeat = 0) {
  const result = outcome.results.find((candidate) => candidate.test.title === title && candidate.repeat === repeat);
  if (result === undefined) {
    throw new Error(
      `no result titled "${title}" (repeat ${String(repeat)}); got: ${outcome.results.map((r) => `${r.test.title}#${String(r.repeat)}`).join(', ')}; run errors: ${JSON.stringify(outcome.report.run.errors)}`,
    );
  }
  return result;
}
