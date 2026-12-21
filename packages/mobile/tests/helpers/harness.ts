import type {
  EngineApp,
  EngineCall,
  EngineNoticeEvent,
  EngineEvent,
  EngineLaunchOptions,
  EngineProvisionOptions,
  EngineProvisionResult,
  EngineStepFactory,
  EngineStepOptions,
  EngineRuntime,
  Screen,
} from '@e2e-dev/core/engine';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { afterEach } from 'vitest';
import { buildEngine, mobileRuntime, type MobileExtension, type MobileEngine } from '../../src/engine.ts';
import type { LaunchPermissions, MobileOptions, MobilePlatform } from '../../src/options.ts';
import type { DeviceConnection, MobileResource, SlotBinding } from '../../src/bindings.ts';
import type { MobileContextMembers } from '../../src/device.ts';
import type { StateCommandRunner } from '../../src/state/index.ts';
import type { AgentDeviceSurface } from '../../src/surface.ts';
import type { ResolvedLaunchArguments } from '../../src/launch-arguments.ts';
import { obj } from '../../src/objects.ts';
import type { MobileKeyboard, MobileNavigateOptions } from '../../src/fixtures.ts';
import { surfaceOf, type MobileHandle } from '../../src/handle.ts';
import { MobileWorkerScope, type MobileRuntime } from '../../src/worker.ts';

export const IOS_TARGET = `t${createHash('sha256').update('ios').digest('hex').slice(0, 8)}`;
export const HOST_TAG = createHash('sha256').update(hostname()).digest('hex').slice(0, 6);
export const OWNER = `h${HOST_TAG}-p${process.pid}`;
import { createFakeClient, SETTINGS_SNAPSHOT, type FakeClient } from './fake-client.ts';

export const PROJECT_ROOT = '/project';

export function operation(signal = new AbortController().signal, timeoutMs = 30_000): EngineCall {
  return { signal, timeoutMs, origin: 'agent' };
}

export function testCall(signal = new AbortController().signal, timeoutMs = 30_000): EngineCall {
  return { signal, timeoutMs, origin: 'test' };
}

export function cleanup(reuse?: boolean | AbortSignal): { readonly signal: AbortSignal; readonly reuseSignal?: AbortSignal } {
  const signal = new AbortController().signal;
  if (reuse === undefined) return { signal };
  if (typeof reuse !== 'boolean') return { signal, reuseSignal: reuse };
  return { signal, reuseSignal: reuse ? new AbortController().signal : AbortSignal.abort() };
}

export interface StartOptions {
  readonly getReservedResources?: () => Promise<readonly string[]>;
  readonly resource?: MobileResource | null;
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: EngineNoticeEvent) => void;
}

export interface Harness {
  readonly engine: MobileEngine<MobilePlatform>;
  readonly runtime: MobileRuntime;
  readonly fake: FakeClient;
  readonly sessions: string[];
  readonly connections: (DeviceConnection | undefined)[];
  readonly app: EngineApp;
  readonly events: EngineEvent[];
  readonly worker: EngineRuntime<MobileExtension>;
  readonly handle: MobileHandle;
  readonly surface: AgentDeviceSurface;
  prepare(options?: Partial<EngineProvisionOptions>): Promise<EngineProvisionResult<MobileResource>>;
  start(options?: StartOptions): Promise<EngineRuntime<MobileExtension>>;
  open(options?: Partial<EngineLaunchOptions>): Promise<MobileHandle>;
}

export type HarnessOptions = Partial<MobileOptions> & {
  readonly bundleId?: string | undefined;
  readonly appPath?: string | undefined;
  readonly launchArguments?: ResolvedLaunchArguments | undefined;
  readonly permissions?: LaunchPermissions | undefined;
  readonly linkBase?: string | undefined;
  readonly identity?: string | undefined;
};

function firstBinding(device: MobileOptions['device']): SlotBinding {
  if (typeof device === 'string') return { device };
  if (Array.isArray(device) && typeof device[0] === 'string') return { device: device[0] };
  return {};
}

const live = new Set<{ dispose(options: { readonly signal: AbortSignal }): Promise<void> }>();

export async function disposeHarnesses(): Promise<void> {
  const left = [...live];
  live.clear();
  await Promise.all(left.map((resource) => resource.dispose({ signal: AbortSignal.timeout(5_000) }).catch(() => undefined)));
}

afterEach(disposeHarnesses);

function track<T extends { dispose(options: { readonly signal: AbortSignal }): Promise<void> }>(resource: T): T {
  live.add(resource);
  const dispose = resource.dispose.bind(resource);
  resource.dispose = (options) => {
    live.delete(resource);
    return dispose(options);
  };
  return resource;
}

export function harness(options: HarnessOptions = {}, pinned = true, stateRunner?: StateCommandRunner): Harness {
  const fake = createFakeClient({
    'capture.snapshot': () => SETTINGS_SNAPSHOT,
    'apps.open': () => ({ session: 's', appName: 'Settings', appBundleId: 'com.apple.Preferences', identifiers: {} }),
    'capture.screenshot': () => ({ logicalWidth: 390, logicalHeight: 844 }),
  });
  const sessions: string[] = [];
  const connections: (DeviceConnection | undefined)[] = [];
  const events: EngineEvent[] = [];
  const { bundleId, appPath, launchArguments, permissions, linkBase, identity, ...engineOptions } = options;
  const runtime = {
    ...mobileRuntime({ platform: 'ios', ...engineOptions }, (session, connection) => {
      sessions.push(session);
      connections.push(connection);
      return fake.client;
    }),
    stateRunner,
  };
  const engine = buildEngine(runtime);
  const app: EngineApp = { declared: obj({ bundleId: bundleId ?? (pinned ? 'Settings' : undefined), appPath, launchArguments, permissions, linkBase, identity }) };
  let worker: EngineRuntime<MobileExtension> | undefined;
  let handle: MobileHandle | undefined;
  const h: Harness = {
    engine,
    runtime,
    fake,
    sessions,
    connections,
    app,
    events,
    get worker() {
      if (worker === undefined) throw new Error('no worker: call start() first');
      return worker;
    },
    get handle() {
      if (handle === undefined) throw new Error('no handle: call open() first');
      return handle;
    },
    get surface() {
      const open = handle === undefined ? undefined : surfaceOf(handle);
      if (open !== undefined && runtime.open.has(open)) return open;
      if (!(worker instanceof MobileWorkerScope)) throw new Error('no surface: call start() first');
      return worker.primary;
    },
    prepare: async (overrides = {}) => {
      const prepared = await engine.provision!({
        runId: 'run-1',
        targetName: 'ios',
        app,
        projectRoot: PROJECT_ROOT,
        headed: false,
        demand: 1,
        signal: new AbortController().signal,
        onEvent: () => undefined,
        ...overrides,
      });
      if (prepared.dispose !== undefined) track(prepared as Required<Pick<typeof prepared, 'dispose'>>);
      return prepared;
    },
    start: async ({ resource: data, getReservedResources = async () => [], signal = new AbortController().signal, onEvent = () => undefined } = {}) => {
      const binding = firstBinding(engineOptions.device);
      const own = data === null ? undefined : (data ?? { binding, session: runtime.pool.sessionFor('run-1', 0, 'ios'), runId: 'run-1', targetName: 'ios' });
      worker = track(await engine.start!({ app, getReservedResources, projectRoot: PROJECT_ROOT, headed: false, signal, onEvent, ...(own === undefined ? {} : { resource: own }) }));
      return worker;
    },
    open: async (overrides = {}) => {
      handle = await h.worker.launch({ signal: new AbortController().signal, onEvent: (event) => events.push(event), ...overrides });
      return handle;
    },
  };
  return h;
}

export function stepFactory(signal = new AbortController().signal, timeoutMs = 30_000): EngineStepFactory {
  return (_options, run) => (...args) => run({ signal, timeoutMs, origin: 'test' }, ...args);
}

export function contextOn(handle: MobileHandle, step: EngineStepFactory = stepFactory()): MobileContextMembers {
  return handle.extend!(step, UNREAD_SCREEN).context;
}

export function keyboardOn(handle: MobileHandle): MobileKeyboard {
  const step = stepFactory();
  const core = {
    type: (text: string) => handle.keyboard!.type!({ text }, testCall()),
    press: (key: string) => handle.keyboard!.press!({ key }, testCall()),
    dismiss: () => handle.keyboard!.dismiss!(testCall()),
  };
  return handle.extend!(step, UNREAD_SCREEN).keyboard!(core, step) as MobileKeyboard;
}

export const UNREAD_SCREEN = {} as Screen;

export interface RecordedExtensions {
  readonly steps: ReadonlyMap<string, EngineStepOptions<never[]>>;
  labelOf(name: string, ...args: unknown[]): string | undefined;
  contextFor(h: Pick<Harness, 'handle'>, callFor?: () => EngineCall): MobileContextMembers;
  screenFor(h: Pick<Harness, 'handle'>, callFor?: () => EngineCall): ReturnType<MobileExtension['screen']>;
  appFor(h: Pick<Harness, 'handle'>): MobileExtension['app'];
}

export function recordedExtensions(): RecordedExtensions {
  const steps = new Map<string, EngineStepOptions<never[]>>();
  const recorder = (callFor = () => testCall(undefined, 5_000)): EngineStepFactory => (options, run) => {
    steps.set(options.name, options as unknown as EngineStepOptions<never[]>);
    return (...args) => run(callFor(), ...args);
  };
  return {
    steps,
    labelOf: (name, ...args) => (steps.get(name)?.label as ((...values: unknown[]) => string) | undefined)?.(...args),
    contextFor: (h, callFor) => contextOn(h.handle, recorder(callFor)),
    screenFor: (h, callFor) => {
      const step = recorder(callFor);
      return h.handle.extend!(step, UNREAD_SCREEN).screen(UNREAD_SCREEN, step) as ReturnType<MobileExtension['screen']>;
    },
    appFor: (h) => h.handle.extend!(recorder(), UNREAD_SCREEN).app,
  };
}

export function navigatorFor(h: Harness): (url: string, options?: MobileNavigateOptions) => Promise<void> {
  return (url, options) => h.handle.navigate!({ url, ...(options === undefined ? {} : { options }) }, { ...operation(), origin: 'test' });
}

export async function openHandle(h: Harness, options: StartOptions = {}): Promise<MobileHandle> {
  await h.start(options);
  const handle = await h.open();
  const { declared } = h.app;
  if (declared['bundleId'] !== undefined || declared['appPath'] !== undefined) await handle.openApp!(undefined, operation());
  return handle;
}
