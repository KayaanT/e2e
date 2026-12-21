import { randomUUID } from 'node:crypto';
import { EngineError, raceAbort, revocableHandle, type EngineDisposeOptions, type EngineLaunchOptions, type EngineStartOptions, type EngineRuntime } from '@e2e-dev/core/engine';
import { mobileApp, type MobileAppDeclaration } from './app.ts';
import { attachedResource, attachTarget, claimAttached } from './attach.ts';
import { deviceKey, reservationId, type MobileResource } from './bindings.ts';
import type { MobileExtension } from './engine.ts';
import { deviceHolder } from './errors.ts';
import { sessionHandle, type MobileHandle } from './handle.ts';
import type { ClientFactory, MobileOptions, MobilePlatform } from './options.ts';
import { isLocal, type DevicePool } from './pool.ts';
import type { StateCommandRunner } from './state/index.ts';
import { pruneDirtySlotLedger, receiptDirectory } from './state/lifecycle.ts';
import { AgentDeviceSurface, type SurfaceSettings } from './surface.ts';

export interface MobileRuntime<Platform extends MobilePlatform = MobilePlatform> {
  readonly options: MobileOptions<Platform>;
  readonly createClient: ClientFactory;
  readonly pool: DevicePool;
  readonly settings: SurfaceSettings;
  readonly open: Set<AgentDeviceSurface>;
  readonly ensureDaemon: (signal: AbortSignal) => Promise<void>;
  readonly stateRunner?: StateCommandRunner | undefined;
}

const CLEANUP_MS = 10_000;

type ReadReservations = EngineStartOptions<MobileResource>['getReservedResources'];

interface FreeDeviceStart {
  readonly app: MobileAppDeclaration;
  readonly projectRoot: string;
  readonly session: string;
  readonly runId: string;
  readonly targetName: string;
  readonly receiptDir?: string | undefined;
  readonly primary: boolean;
  readonly device?: string | undefined;
  readonly getReservedResources: ReadReservations;
}

async function startOnFreeDevice(
  runtime: MobileRuntime,
  start: FreeDeviceStart,
  driven: ReadonlySet<string>,
  signal: AbortSignal,
  notice: (line: string) => void,
  reserve?: (device: string) => boolean,
): Promise<AgentDeviceSurface | undefined> {
  if (!runtime.pool.drivesLocalDevices) return undefined;
  const excluded = new Set(driven);
  for (;;) {
    const reserved = runtime.pool.reservations(await start.getReservedResources?.(signal));
    const skip = new Set([...excluded, ...reserved]);
    const binding = await runtime.pool.acquire(start.session, skip, signal, notice, { primary: start.primary, device: start.device, ...(reserve === undefined ? {} : { reserve }) });
    if (binding === undefined) return undefined;
    const surface = new AgentDeviceSurface(runtime.options, runtime.createClient, runtime.pool, runtime.settings, runtime.stateRunner);
    try {
      const { session, runId, targetName, receiptDir } = start;
      await surface.start({ app: start.app, projectRoot: start.projectRoot, resource: { binding, session, runId, targetName, receiptDir }, signal });
      return surface;
    } catch (cause) {
      await surface.dispose({ signal: AbortSignal.timeout(CLEANUP_MS), timeoutMs: CLEANUP_MS }).catch(() => undefined);
      const holder = deviceHolder(cause);
      const refused = deviceKey(binding);
      if (holder === undefined || refused === undefined || skip.has(refused)) throw cause;
      notice(`${refused} is held by agent-device session "${holder}"; trying the next free device`);
      excluded.add(refused);
    }
  }
}

export async function startWorker(runtime: MobileRuntime, options: EngineStartOptions<MobileResource>): Promise<EngineRuntime<MobileExtension>> {
  const app = mobileApp(options.app.declared);
  const { signal, projectRoot, getReservedResources } = options;
  const notice = (message: string): void => options.onEvent({ type: 'notice', message });
  let resource = options.resource;
  let releaseWorker: (() => void) | undefined;
  if (resource === undefined) {
    if (runtime.pool.drivesLocalDevices) {
      const reservedDevices = runtime.pool.reservations(await getReservedResources?.(signal));
      const attached = await attachTarget(runtime, signal, { reservedDevices });
      if (attached !== undefined) {
        const runId = randomUUID();
        notice(`running inside agent-device session "${attached.requested}" on ${attached.deviceName}, which stays open when this worker ends`);
        const release = claimAttached(attached.address, `${runId}\0unprepared`, 'worker', attached.requested);
        const receiptDir = receiptDirectory();
        resource = { ...attachedResource(attached, { runId }), receiptDir };
        releaseWorker = () => {
          release();
          pruneDirtySlotLedger(receiptDir);
        };
      } else {
        await runtime.ensureDaemon(signal);
      }
    }
    if (resource === undefined) return startUnprepared(runtime, app, projectRoot, signal, notice, getReservedResources);
  } else if (resource.binding.attached === true) {
    releaseWorker = claimAttached(resource.session, `${resource.runId}\0${resource.targetName}`, 'worker', resource.session);
  } else if (isLocal(resource.binding)) {
    await runtime.ensureDaemon(signal);
  }
  const primary = new AgentDeviceSurface(runtime.options, runtime.createClient, runtime.pool, runtime.settings, runtime.stateRunner);
  try {
    await primary.start({ app, projectRoot, resource, signal });
  } catch (cause) {
    await primary.dispose({ signal: AbortSignal.timeout(CLEANUP_MS) }).catch(() => undefined);
    releaseWorker?.();
    throw cause;
  }
  return new MobileWorkerScope(runtime, primary, resource, app, projectRoot, notice, getReservedResources, releaseWorker);
}

async function startUnprepared(runtime: MobileRuntime, app: MobileAppDeclaration, projectRoot: string, signal: AbortSignal, notice: (line: string) => void, getReservedResources: ReadReservations): Promise<MobileWorkerScope> {
  const runId = randomUUID();
  const own = { session: runtime.pool.sessionFor(runId, 0, 'unprepared'), runId, targetName: 'unprepared', receiptDir: receiptDirectory() };
  const primary = await startOnFreeDevice(runtime, { ...own, app, projectRoot, primary: true, getReservedResources }, new Set(), signal, notice);
  if (primary === undefined) {
    const attach = runtime.pool.drivesLocalDevices ? '; to drive a device a session you opened holds, run inside it with `AGENT_DEVICE_SESSION=<name>`' : '';
    throw new EngineError(
      'ENGINE_FAILURE',
      `no free ${runtime.options.platform} device for this worker: every device the target may drive is held by another session, or a device provider leases only when the run prepares the target${attach}`,
      { retryable: false },
    );
  }
  return new MobileWorkerScope(runtime, primary, { ...own, binding: {} }, app, projectRoot, notice, getReservedResources, () => pruneDirtySlotLedger(own.receiptDir));
}

export class MobileWorkerScope implements EngineRuntime<MobileExtension> {
  private primaryTaken = false;
  private readonly extra = new Set<AgentDeviceSurface>();
  private readonly reserving = new Set<string>();
  private disposed = false;
  private readonly closing = new AbortController();
  private readonly pending = new Set<Promise<MobileHandle>>();

  constructor(
    private readonly runtime: MobileRuntime,
    readonly primary: AgentDeviceSurface,
    private readonly own: MobileResource,
    private readonly app: MobileAppDeclaration,
    private readonly projectRoot: string,
    private readonly notice: (line: string) => void,
    private readonly getReservedResources: ReadReservations,
    private readonly releaseWorker?: () => void,
  ) {}

  async launch(options: EngineLaunchOptions): Promise<MobileHandle> {
    const device = this.runtime.pool.launchDevice(options.overrides);
    if (this.disposed) throw disposedWorker();
    if (options.signal.aborted) throw new EngineError('CANCELLED', 'opening the mobile handle was cancelled', { retryable: false });
    const opening = { ...options, signal: AbortSignal.any([options.signal, this.closing.signal]) };
    const usePrimary = !this.primaryTaken && (device === undefined || this.matchesPrimary(device));
    const handle = (usePrimary ? this.openPrimary(opening) : this.openAnother(opening, device)).catch((cause: unknown) => {
      throw this.disposed ? disposedWorker() : cause;
    });
    this.pending.add(handle);
    const settled = (): void => {
      this.pending.delete(handle);
    };
    handle.then(settled, settled);
    return handle;
  }

  private matchesPrimary(device: string): boolean {
    const lower = device.toLowerCase();
    if (this.own.binding.device?.toLowerCase() === lower || this.primary.boundDevice.deviceName?.toLowerCase() === lower) return true;
    const { platform } = this.runtime.options;
    return this.primary.drives?.devices.some((id) => reservationId(platform, id) === reservationId(platform, device) || id.toLowerCase() === lower) === true;
  }

  private async openPrimary(options: EngineLaunchOptions): Promise<MobileHandle> {
    this.primaryTaken = true;
    try {
      await this.primary.open(options);
      if (this.disposed) {
        await this.primary.close({ signal: AbortSignal.timeout(CLEANUP_MS), timeoutMs: CLEANUP_MS }).catch(() => undefined);
        throw disposedWorker();
      }
    } catch (cause) {
      this.primaryTaken = false;
      throw cause;
    }
    this.runtime.open.add(this.primary);
    return sessionHandle(
      revocableHandle(this.primary, async (closeOptions) => {
        this.runtime.open.delete(this.primary);
        try {
          await this.primary.close(closeOptions);
        } finally {
          this.primaryTaken = false;
        }
      }, 'mobile handle'),
    );
  }

  private async openAnother(options: EngineLaunchOptions, device: string | undefined): Promise<MobileHandle> {
    const start = {
      app: this.app,
      projectRoot: this.projectRoot,
      session: this.runtime.pool.contextSessionFor(this.own.session),
      runId: this.own.runId,
      targetName: this.own.targetName,
      receiptDir: this.own.receiptDir,
      primary: false,
      getReservedResources: this.getReservedResources,
      device,
    };
    const claimed: string[] = [];
    const reserve = (name: string): boolean => {
      const id = reservationId(this.runtime.options.platform, name);
      if (this.driven().has(id)) return false;
      this.reserving.add(id);
      claimed.push(id);
      return true;
    };
    let surface: AgentDeviceSurface | undefined;
    try {
      const { onEvent } = options;
      const notice = onEvent ? (message: string) => onEvent({ type: 'notice', message }) : this.notice;
      surface = await startOnFreeDevice(this.runtime, start, this.driven(), options.signal, notice, reserve);
      if (surface === undefined) {
        if (device !== undefined) throw new EngineError('UNSUPPORTED_CAPABILITY', `device ${device} is already in use or reserved for another worker`, { retryable: false });
        throw new EngineError(
          'UNSUPPORTED_CAPABILITY',
          `another context needs another ${this.runtime.options.platform} device, and none the target may drive is free: boot another simulator or emulator, or list one more in the target's \`device\` option`,
          { retryable: false },
        );
      }
      try {
        await surface.open(options);
        if (this.disposed) throw disposedWorker();
      } catch (cause) {
        await surface.dispose({ signal: AbortSignal.timeout(CLEANUP_MS), timeoutMs: CLEANUP_MS }).catch(() => undefined);
        throw cause;
      }
      this.extra.add(surface);
    } finally {
      for (const id of claimed) this.reserving.delete(id);
    }
    this.runtime.open.add(surface);
    return sessionHandle(
      revocableHandle(surface, async (closeOptions) => {
        this.runtime.open.delete(surface);
        this.extra.delete(surface);
        try {
          await surface.close(closeOptions);
        } finally {
          await surface.dispose(closeOptions);
        }
      }, 'mobile handle'),
    );
  }

  private driven(): Set<string> {
    const devices = new Set(this.reserving);
    for (const surface of [this.primary, ...this.extra]) {
      for (const device of surface.drives?.devices ?? []) devices.add(reservationId(this.runtime.options.platform, device));
    }
    return devices;
  }

  async dispose(options: EngineDisposeOptions): Promise<void> {
    this.disposed = true;
    this.closing.abort(disposedWorker());
    const extra = [...this.extra];
    this.extra.clear();
    for (const surface of [this.primary, ...extra]) this.runtime.open.delete(surface);
    const budget = options.timeoutMs === undefined ? options.signal : AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]);
    const results = await Promise.allSettled([
      raceAbort(Promise.allSettled(this.pending), budget, 'stopping an open under way').catch(() => undefined),
      this.primary.dispose(options),
      ...extra.map((surface) => surface.dispose({ signal: options.signal, ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) })),
    ]);
    if (this.releaseWorker !== undefined) this.primary.whenSettled(this.releaseWorker);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  }
}

function disposedWorker(): EngineError {
  return new EngineError('INVALID_STATE', 'this mobile worker was disposed while a context opened on it', { retryable: false });
}
