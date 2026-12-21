import type { DeviceBootOptions } from 'agent-device';
import { ConfigurationError, EngineError, isE2EError, withinCleanupBudget, type EngineDisposeOptions } from '@e2e-dev/core/engine';
import { deviceLabel, deviceSelection, type DeviceSelection, type PoolPrepareInfo, type SlotBinding } from './bindings.ts';
import { isDpUnsupported, isNoSession, isRunnerFailure, deviceHolder, message, runCommand } from './errors.ts';
import type { AgentDeviceClient, MobilePlatform } from './options.ts';

export function bootRequest(selection: DeviceSelection): DeviceSelection & Pick<DeviceBootOptions, 'pick'> {
  const named = selection.device ?? selection.udid ?? selection.serial;
  return named === undefined ? { ...selection, pick: 'newest' } : selection;
}

export function untilAborted(promise: Promise<unknown>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const settle = (): void => {
      signal.removeEventListener('abort', settle);
      resolve();
    };
    signal.addEventListener('abort', settle, { once: true });
    promise.then(settle, settle);
  });
}

export interface SessionClose {
  readonly session: string;
  reason: string | undefined | null;
}

interface TrackedClose extends SessionClose {
  readonly done: Promise<void>;
}

async function closeSession(client: AgentDeviceClient): Promise<string | undefined> {
  try {
    await client.sessions.close();
  } catch (cause) {
    if (!isNoSession(cause)) return message(cause);
  }
}

export class WarmedSessions {
  private readonly open = new Map<string, AgentDeviceClient>();
  private readonly closes: TrackedClose[] = [];

  constructor(private readonly log: (line: string) => void) {}

  hold(session: string, client: AgentDeviceClient): void {
    this.open.set(session, client);
  }

  forget(session: string): void {
    this.open.delete(session);
  }

  async abandon(session: string, signal: AbortSignal): Promise<void> {
    const client = this.open.get(session);
    this.open.delete(session);
    if (client === undefined) return;
    await untilAborted(this.track(session, closeSession(client)), signal);
  }

  abandonBoot(boot: Promise<unknown>, client: AgentDeviceClient, session: string): void {
    this.open.delete(session);
    const close = () => closeSession(client);
    void close();
    void this.track(session, boot.then(close, close));
  }

  async close(signal: AbortSignal, timeoutMs: number | undefined): Promise<readonly SessionClose[]> {
    for (const [session, client] of this.open) void this.track(session, closeSession(client));
    this.open.clear();
    const closes = this.closes.splice(0);
    await waitForCloses(Promise.all(closes.map((close) => close.done)), signal, timeoutMs);
    return closes;
  }

  private track(session: string, closing: Promise<string | undefined>): Promise<void> {
    const close: TrackedClose = {
      session,
      reason: null,
      done: closing.then((reason) => {
        close.reason = reason;
        if (reason !== undefined) this.log(`a warmed session did not close: ${reason}`);
      }),
    };
    this.closes.push(close);
    return close.done;
  }
}

export function unclosedSessions(closes: readonly SessionClose[]): string | undefined {
  const open = closes
    .filter((close) => close.reason !== undefined)
    .map(({ session, reason }) => `"${session}" (${reason ?? 'the close did not finish in time'})`)
    .join(', ');
  return open === '' ? undefined : `agent-device could not close session ${open}`;
}

function waitForCloses(closes: Promise<unknown>, signal: AbortSignal, timeoutMs: number | undefined): Promise<void> {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) return untilAborted(closes, signal);
  if (timeoutMs <= 1) return Promise.resolve();
  const reserveMs = Math.min(250, Math.ceil(timeoutMs / 4));
  return withinCleanupBudget(closes, { signal, timeoutMs: timeoutMs - reserveMs });
}

const ROLLBACK_TIMEOUT_MS = 30_000;

export async function rollback(cause: unknown, cleanup: (options: EngineDisposeOptions) => Promise<void>, log: (line: string) => void): Promise<unknown> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), ROLLBACK_TIMEOUT_MS);
  try {
    await cleanup({ signal: deadline.signal, timeoutMs: ROLLBACK_TIMEOUT_MS });
    return cause;
  } catch (failure) {
    deadline.abort();
    const detail = message(failure);
    log(`cleanup after failed prepare: ${detail}`);
    return withDetail(cause, detail);
  } finally {
    clearTimeout(timer);
  }
}

export function withDetail(cause: unknown, detail: string): Error {
  if (isE2EError(cause) && cause.category === 'configuration') return new ConfigurationError(cause.code, `${cause.message}\n${detail}`, { cause });
  if (cause instanceof EngineError) return new EngineError(cause.code, `${cause.message}\n${detail}`, { retryable: cause.retryable, cause });
  return new EngineError('ENGINE_FAILURE', `${cause instanceof Error ? message(cause) : String(cause)}\n${detail}`, { retryable: false, cause });
}

export interface WarmSlot {
  readonly platform: MobilePlatform;
  readonly binding: SlotBinding;
  readonly session: string;
  readonly slot: number;
  readonly slots: number;
  readonly movable: boolean;
}

export async function warmSession(
  sessions: WarmedSessions,
  client: AgentDeviceClient,
  warm: WarmSlot,
  info: PoolPrepareInfo,
  progress: { booted: boolean } = { booted: false },
): Promise<void> {
  const { platform, binding, session } = warm;
  const label = deviceLabel(binding) ?? `a booted ${platform} device`;
  const where = deviceSelection(platform, binding);
  const at = `session ${session} on ${label}`;
  sessions.hold(session, client);
  info.log(`booting ${label} (${warm.slot + 1} of ${warm.slots})`);
  const took: string[] = [];
  let boot: Promise<unknown> | undefined;
  try {
    await timed(took, 'boot', () => runCommand('boot', () => (boot = client.devices.boot(bootRequest(where))), info.signal, at));
    progress.booted = true;
    if (platform === 'ios') await timed(took, 'iOS runner', () => prepareRunner(client, where, info, at, warm.movable, binding.leaseId !== undefined));
  } catch (cause) {
    if (!progress.booted && boot !== undefined && info.signal.aborted) sessions.abandonBoot(boot, client, session);
    if (cause instanceof Error && isDpUnsupported(cause.cause)) sessions.forget(session);
    throw cause;
  } finally {
    info.log(`${label}: ${took.join(', ')}`);
  }
}

async function timed<T>(took: string[], name: string, step: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await step();
  } finally {
    took.push(`${name} ${((performance.now() - start) / 1000).toFixed(1)}s`);
  }
}

async function prepareRunner(client: AgentDeviceClient, where: DeviceSelection, info: PoolPrepareInfo, at: string, movable: boolean, leased: boolean): Promise<void> {
  try {
    await runCommand('prepare ios-runner', () => client.command.prepare({ action: 'ios-runner', ...where }), info.signal, at);
  } catch (cause) {
    if (info.signal.aborted || isRunnerFailure(cause) || (movable && deviceHolder(cause) !== undefined)) throw cause;
    if (leased && cause instanceof EngineError && cause.code === 'UNSUPPORTED_CAPABILITY') return;
    info.log(`${at}: automation runner not prepared (${message(cause)}); the first attempt starts it`);
  }
}
