import path from 'node:path';
import { callAborted, ConfigurationError, EngineError, isE2EError, raceAbort, type EngineDisposeOptions, type EngineProvisionResult } from '@e2e-dev/core/engine';
import { isSlotBinding, type MobileResource, type PoolPrepareInfo, type SlotBinding } from './bindings.ts';
import { message } from './errors.ts';
import { installedPackage } from './lease/package.ts';
import { isLink } from './links.ts';
import { obj } from './objects.ts';
import type { DeviceLease, DeviceProvider, DeviceReleaseContext } from './provider.ts';
import { rollback, unclosedSessions, warmSession, WarmedSessions, withDetail, type SessionClose } from './warm.ts';
import type { MobileRuntime } from './worker.ts';

const REJECTED_LEASE =
  'returned a lease without an id and a daemon baseUrl or JSON client configuration (no `session`, daemon keys, `coordinateUnit`, or `coordinateDensity`, since the coordinates follow `mobile({ coordinates })`)';

export async function prepareLeased(runtime: MobileRuntime, provider: DeviceProvider, info: PoolPrepareInfo): Promise<EngineProvisionResult<MobileResource>> {
  if (info.slots <= 0) return {};
  const { platform } = runtime.options;
  const { runId, targetName, env, slots } = info;
  const log = (line: string): void => info.log(`${provider.name}: ${line}`);
  const appPath = info.app.appPath === undefined ? undefined : path.resolve(info.projectRoot, info.app.appPath);
  info.log(`leasing ${slots} ${platform} device(s) from ${provider.name}`);
  const held: DeviceLease[] = [];
  const failed = new AbortController();
  const acquireSignal = AbortSignal.any([info.signal, failed.signal]);
  let first: { cause: unknown } | undefined;
  const siblingErrors: string[] = [];
  const requests = Array.from({ length: slots }, async (_, slot) => {
    const lease: unknown = await provider.acquire({
      platform,
      runId,
      targetName,
      slot,
      slots,
      agentDeviceVersion: agentDeviceVersion(),
      app: info.app.bundleId,
      appPath,
      projectRoot: info.projectRoot,
      env,
      signal: acquireSignal,
      log: (line) => info.log(`${provider.name} (${slot + 1} of ${slots}): ${line}`),
    });
    if (!isGrantedLease(lease)) throw new Error(REJECTED_LEASE);
    held.push(lease);
    return lease;
  });
  const settled = await Promise.allSettled(requests.map((request, slot) => request.catch((cause: unknown) => {
    if (first === undefined) {
      first = { cause };
      failed.abort();
    } else if (!acquireCancelled(cause, acquireSignal.reason)) {
      const detail = `slot ${slot + 1}: ${message(cause)}`;
      siblingErrors.push(detail);
      log(detail);
    }
    throw cause;
  })));
  const release = ({ signal, timeoutMs }: EngineDisposeOptions): Promise<void> => releaseAll(provider, held.splice(0), { runId, targetName, env, signal, timeoutMs, log });
  if (first !== undefined) throw await rollback(acquireFailure(provider, first.cause, siblingErrors), release, info.log);
  const leases = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));

  const sessions = new WarmedSessions(info.log);
  const closeAndRelease = async (options: EngineDisposeOptions): Promise<{ closes: readonly SessionClose[]; failure?: { cause: unknown } }> => {
    let failure: { cause: unknown } | undefined;
    const released = release(options).catch((cause: unknown) => {
      failure = { cause };
    });
    const [closes] = await Promise.all([sessions.close(options.signal, options.timeoutMs), released]);
    return failure === undefined ? { closes } : { closes, failure };
  };
  const dispose = async (options: EngineDisposeOptions): Promise<void> => {
    const { closes, failure } = await closeAndRelease(options);
    if (failure === undefined) {
      for (const { session, reason } of closes) if (reason === null) info.log(`agent-device close timed out for session "${session}"`);
      return;
    }
    const unclosed = unclosedSessions(closes);
    throw unclosed === undefined ? failure.cause : withDetail(failure.cause, unclosed);
  };
  const undo = async (options: EngineDisposeOptions): Promise<void> => {
    const { closes, failure } = await closeAndRelease(options);
    const reported = failure === undefined ? closes.filter(({ reason }) => reason === null) : closes;
    const problems = [unclosedSessions(reported), failure === undefined ? undefined : message(failure.cause)].filter((problem) => problem !== undefined);
    if (problems.length > 0) throw new Error(problems.join('\n'));
  };

  try {
    const bindings = leases.map((lease, slot) => {
      const binding = leaseBinding(provider, lease, appPath, log);
      const session = runtime.pool.sessionFor(runId, slot, targetName);
      return { binding, session };
    });

    const siblings = new AbortController();
    const signal = AbortSignal.any([info.signal, siblings.signal]);
    let failure: { cause: unknown } | undefined;
    await Promise.all(bindings.map(async ({ binding, session }, slot) => {
      if (signal.aborted) return;
      try {
        const client = runtime.createClient(session, binding);
        await warmSession(sessions, client, { platform, binding, session, slot, slots, movable: false }, { ...info, signal });
      } catch (cause) {
        if (signal.aborted) return;
        failure = { cause };
        siblings.abort();
      }
    }));
    if (failure !== undefined) throw failure.cause;
    if (info.signal.aborted) throw isE2EError(info.signal.reason) ? info.signal.reason : callAborted(info.signal, 'device warm-up');
    const resources = bindings.map(({ binding, session }) => ({ binding: obj({ ...binding, session }), session, runId, targetName }));
    return { resources, dispose };
  } catch (cause) {
    throw await rollback(cause, undo, info.log);
  }
}

function acquireCancelled(cause: unknown, reason: unknown): boolean {
  return cause === reason || (cause instanceof Error && cause.name === 'AbortError' && cause.cause === reason);
}

function acquireFailure(provider: DeviceProvider, cause: unknown, siblingErrors: readonly string[]): Error {
  const text = [`device provider "${provider.name}" could not lease a device: ${message(cause)}`, ...siblingErrors].join('\n');
  if (cause instanceof EngineError) return new EngineError(cause.code, text, { retryable: cause.retryable, cause });
  if (isE2EError(cause) && cause.category === 'configuration') return new ConfigurationError(cause.code, text, { cause });
  return new EngineError('ENGINE_FAILURE', text, { retryable: false, cause });
}

async function releaseAll(provider: DeviceProvider, leases: readonly DeviceLease[], context: DeviceReleaseContext): Promise<void> {
  if (leases.length === 0) return;
  const pending = new Map(leases.map((lease, index) => [index, lease]));
  const rejected: { readonly lease: DeviceLease; readonly cause: unknown }[] = [];
  const releases = Promise.all(
    leases.map(async (lease, index) => {
      try {
        await provider.release(lease, context);
      } catch (cause) {
        rejected.push({ lease, cause });
      } finally {
        pending.delete(index);
      }
    }),
  );
  await raceAbort(releases, context.signal, `releasing devices of "${provider.name}"`).catch(() => undefined);
  if (pending.size === 0 && rejected.length === 0) {
    context.log(`released ${leases.length} device(s)`);
    return;
  }
  const within = context.timeoutMs === undefined ? 'before cleanup was cancelled' : `within ${String(context.timeoutMs)}ms`;
  const details = [
    ...rejected.map(({ lease, cause }) => `could not release device ${lease.id}: ${message(cause)}`),
    ...(pending.size === 0 ? [] : [`did not release ${[...pending.values()].map((lease) => `device ${lease.id}`).join(', ')} ${within}`]),
  ];
  const text = `device provider "${provider.name}" ${details.join('; ')}`;
  const first = rejected[0]?.cause;
  if (pending.size === 0 && isE2EError(first) && rejected.every(({ cause }) => isE2EError(cause) && cause.category === 'configuration')) throw new ConfigurationError(first.code, text, { cause: first });
  throw new EngineError('ENGINE_FAILURE', text, { retryable: false, ...(first === undefined ? {} : { cause: first }) });
}

function leaseBinding(provider: DeviceProvider, lease: DeviceLease, appPath: string | undefined, log: (line: string) => void): SlotBinding {
  const refused = (problem: string) => new EngineError('ENGINE_FAILURE', `device provider "${provider.name}" could not lease a device: ${problem}`, { retryable: false });
  if (!isDeviceLease(lease)) throw refused(REJECTED_LEASE);
  if (lease.installedApp !== undefined && appPath === undefined) throw refused('reported an installed app for a request without `appPath`');
  if (lease.installedApp !== undefined && isLink(lease.installedApp)) throw refused('reported an installed app that is a link, not a bundle id or package');
  log(`leased ${lease.id}${lease.device === undefined ? '' : ` (${lease.device})`}`);
  return obj({ leaseId: lease.id, device: lease.device, deviceId: lease.deviceId, daemon: lease.daemon, client: lease.client, installedApp: lease.installedApp });
}

function isGrantedLease(value: unknown): value is Pick<DeviceLease, 'id'> {
  return typeof value === 'object' && value !== null && typeof (value as { id?: unknown }).id === 'string';
}

function isDeviceLease(lease: DeviceLease): boolean {
  const declared: unknown = { ...lease, leaseId: undefined, session: undefined, attached: undefined };
  return isSlotBinding(declared) && (declared.daemon !== undefined || declared.client !== undefined);
}

let resolvedAgentDeviceVersion: string | undefined;

function agentDeviceVersion(): string {
  return resolvedAgentDeviceVersion ??= installedPackage(import.meta.resolve('agent-device')).version;
}
