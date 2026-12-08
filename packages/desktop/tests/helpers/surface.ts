/**
 * A `DesktopSurface` on the scripted driver, shared by the surface's test
 * files: each file calls `afterEach(cleanUp)`, which disposes the surfaces
 * a test made, kills the processes standing in for apps, and removes the
 * artifact directories it was given.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { EngineAppInfo, OperationContext } from '@e2e-dev/core/engine';
import { resolveOptions, type DesktopPlatform } from '../../src/options.ts';
import { DesktopSurface } from '../../src/surface.ts';
import { fakeDriver, killSpawned, type FakeDriver, type Scenario } from './fake-driver.ts';

export const signal = new AbortController().signal;
const surfaces: DesktopSurface[] = [];

/** The artifact directories attempts were given, removed after each test. */
const artifactDirs: string[] = [];

/** Disposes every surface a test made, which removes its private state directory, and what the test left. */
export async function cleanUp(): Promise<void> {
  for (const surface of surfaces.splice(0)) await surface.dispose({ signal, timeoutMs: 2_000 }).catch(() => undefined);
  killSpawned();
  for (const directory of artifactDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
}

/** A new artifact directory, removed after the test. */
export function artifacts(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'artifacts-'));
  artifactDirs.push(directory);
  return directory;
}

/** An operation on a 10 s budget. */
export function operation(origin: 'test' | 'agent' = 'test'): OperationContext {
  return { signal, timeoutMs: 10_000, runId: 'run', attemptId: 'attempt', origin };
}

export interface Launch {
  /** The run's own `--headed`, as `init` receives it. */
  readonly runHeaded?: boolean;
  readonly openTimeoutMs?: number;
  readonly observe?: boolean;
  readonly options?: Parameters<typeof resolveOptions>[0];
  readonly launchArgumentValues?: EngineAppInfo['launchArgumentValues'];
  readonly app?: EngineAppInfo;
  readonly projectRoot?: string;
  /** The OS the surface drives; macOS unless a test says otherwise. */
  readonly platform?: DesktopPlatform;
  /** The run's environment; a Mac's, with a secret in it, unless a test says otherwise. */
  readonly env?: Readonly<Record<string, string>>;
  /** Whether the worker serves an `e2e mcp` session, as `init` receives it. */
  readonly liveSession?: boolean;
}

/** A surface on the scripted driver, initialized but with nothing launched. */
export async function initialized(scenario: Scenario | FakeDriver = {}, { options = {}, runHeaded = false, launchArgumentValues, app, projectRoot = process.cwd(), platform = 'macos', env, liveSession }: Launch = {}) {
  const fake = 'calls' in scenario ? scenario : fakeDriver(scenario);
  const surface = new DesktopSurface(resolveOptions({ settle: false, ...options }), platform, () => fake);
  surfaces.push(surface);
  const logs: string[] = [];
  await surface.init({
    runId: 'run',
    targetName: 'macos',
    projectRoot,
    app: app ?? { bundleId: 'dev.e2e.spike.form', ...(launchArgumentValues === undefined ? {} : { launchArgumentValues }) },
    // A secret in the run's environment, which the app the engine launches may not see.
    env: env ?? { HOME: '/Users/ada', PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', LC_ALL: 'C', E2E_PROBE_SECRET: 'hunter2' },
    headed: runHeaded,
    ...(liveSession === undefined ? {} : { liveSession }),
    workerSlot: 0,
    signal,
    log: (line) => logs.push(line),
  });
  return { surface, fake, logs };
}

/** A surface on the scripted driver, with the form launched (a real child process as the app) and observed once. */
export async function launched(scenario: Scenario | FakeDriver = {}, launch: Launch = {}) {
  const { openTimeoutMs = 10_000, observe = true } = launch;
  const { surface, fake, logs } = await initialized(scenario, launch);
  await surface.restart({ ...operation(), timeoutMs: openTimeoutMs });
  const nodes = observe ? await surface.observe(operation(), undefined).then((observed) => [observed.root, ...(observed.root.children ?? [])]) : [];
  const byTestId = (value: string) => {
    const node = nodes.find((candidate) => candidate.testId === value);
    if (node === undefined) throw new Error(`no node ${value}`);
    return node.ref;
  };
  return { surface, fake, byTestId, logs };
}

/** The arguments of the newest call of a method. */
export function last<T = Record<string, unknown>>(fake: FakeDriver, method: string): T | undefined {
  return fake.of(method).at(-1)?.args[0] as T | undefined;
}
