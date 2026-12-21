import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { EngineApp, EngineCall } from '@e2e-dev/core/engine';
import { expect, vi } from 'vitest';
import type { ResolvedLaunchArguments } from '../../src/launch-arguments.ts';
import { resolveOptions, type DesktopPlatform } from '../../src/options.ts';
import { DesktopSurface } from '../../src/surface.ts';
import { alive, fakeDriver, killSpawned, snapshotAnswer, type Answer, type FakeDriver, type Scenario } from './fake-driver.ts';

export const signal = new AbortController().signal;
const surfaces: DesktopSurface[] = [];

const scratchDirs: string[] = [];

export async function cleanUp(): Promise<void> {
  for (const surface of surfaces.splice(0)) await surface.dispose(signal, 2_000).catch(() => undefined);
  killSpawned();
  for (const directory of scratchDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
}

export function scratchDir(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'scratch-'));
  scratchDirs.push(directory);
  return directory;
}

export function operation(origin: 'test' | 'agent' = 'test'): EngineCall {
  return { signal, timeoutMs: 10_000, origin };
}

export interface Launch {
  readonly runHeaded?: boolean;
  readonly openTimeoutMs?: number;
  readonly observe?: boolean;
  readonly options?: Parameters<typeof resolveOptions>[0];
  readonly launchArguments?: ResolvedLaunchArguments;
  readonly app?: EngineApp['declared'];
  readonly projectRoot?: string;
  readonly platform?: DesktopPlatform;
  readonly env?: Readonly<Record<string, string>>;
}

export async function startedSurface(scenario: Scenario | FakeDriver = {}, { options = {}, runHeaded = false, launchArguments, app, projectRoot = process.cwd(), platform = 'macos', env }: Launch = {}) {
  const fake = 'calls' in scenario ? scenario : fakeDriver(scenario);
  const surface = new DesktopSurface(resolveOptions({ settle: false, ...options }), platform, () => fake);
  surfaces.push(surface);
  const logs: string[] = [];
  await surface.start({
    projectRoot,
    app: { declared: app ?? { bundleId: 'dev.e2e.spike.form', ...(launchArguments === undefined ? {} : { launchArguments }) } },
    env: env ?? { HOME: '/Users/ada', PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', LC_ALL: 'C', E2E_PROBE_SECRET: 'hunter2' },
    headed: runHeaded,
    signal,
    onEvent: (event) => logs.push(event.message),
  });
  return { surface, fake, logs };
}

export async function launched(scenario: Scenario | FakeDriver = {}, launch: Launch = {}) {
  const { openTimeoutMs = 10_000, observe = true } = launch;
  const { surface, fake, logs } = await startedSurface(scenario, launch);
  await surface.openApp({ ...operation(), timeoutMs: openTimeoutMs }, true);
  const nodes = observe ? await surface.observe(operation(), undefined).then((observed) => [observed.root, ...(observed.root.children ?? [])]) : [];
  const byTestId = (value: string) => {
    const node = nodes.find((candidate) => candidate.testId === value);
    if (node === undefined) throw new Error(`no node ${value}`);
    return node.ref;
  };
  return { surface, fake, byTestId, logs };
}

export function useFakeClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
}

export async function onFakeClock<T>(run: () => Promise<T>): Promise<T> {
  const result = run();
  const settled = result.then(
    () => true,
    () => true,
  );
  const turn = () => new Promise<false>((resolve) => setImmediate(() => resolve(false)));
  while (!(await Promise.race([settled, turn()]))) {
    if (vi.getTimerCount() > 0) await vi.advanceTimersToNextTimerAsync();
  }
  return result;
}

export function last<T = Record<string, unknown>>(fake: FakeDriver, method: string): T | undefined {
  return fake.of(method).at(-1)?.args[0] as T | undefined;
}

export async function gone(pid: number, ms = 3_000): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    if (!alive(pid)) return true;
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export const ok = (data: unknown): Answer => ({ ok: true, data });

export const LOCKED = { code: 'ENGINE_FAILURE', retryable: false, message: expect.stringMatching(/^the screen is locked, so no window of SpikeForm can be read/) };

export function workerHome(surface: DesktopSurface): string {
  const home = (surface as unknown as { appProcess: { home: string | undefined } }).appProcess.home;
  if (home === undefined) throw new Error('the surface has no worker directory: it was not started');
  return home;
}

export function windows(list: (pid: number) => readonly Record<string, unknown>[], sleepMs?: number) {
  return (fake: FakeDriver): Answer => ({ ok: true, data: list(fake.pid).map((window) => ({ pid: fake.pid, ...window })), ...(sleepMs === undefined ? {} : { sleepMs }) });
}

export function renamed(name: string, from: string, to: string): Answer {
  return JSON.parse(JSON.stringify(snapshotAnswer(name)).replaceAll(from, to)) as Answer;
}

export function screen(windowId: string, tree: Record<string, unknown>, extra: Record<string, unknown> = {}): Answer {
  return ok({ snapshot_id: 's', window: { id: windowId }, tree: { role: 'window', ...tree }, ...extra });
}

export const testId = (value: string) => ({ kind: 'query', query: { kind: 'testId', value: { kind: 'string', value, exact: true } } }) as const;

export function inputs(fake: FakeDriver): string[] {
  return fake.calls.flatMap((call) => {
    if (call.method === 'act') return [(call.args[0] as { action: string }).action];
    if (call.method === 'typeText') return [`typeText ${(call.args[0] as { text: string }).text}`];
    if (call.method === 'press') return [`press ${(call.args[0] as { combo: string }).combo}`];
    if (call.method === 'pointer' || call.method === 'focusWindow') return [call.method];
    return [];
  });
}
