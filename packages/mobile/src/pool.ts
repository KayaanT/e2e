import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { ConfigurationError, EngineError, rejectUnknownOptions, TestError, type EngineDisposeOptions, type EngineProvisionResult } from '@e2e-dev/core/engine';
import { obj } from './objects.ts';
import {
  deviceKey,
  deviceLabel,
  deviceSelection,
  readsAsDeviceId,
  reservationId,
  type MobileResource,
  type PoolPrepareInfo,
  type SlotBinding,
} from './bindings.ts';
import { deviceHolder, isShortLivedClaim, runCommand } from './errors.ts';
import type { AgentDeviceClient, MobileOptions, MobilePlatform, ClientFactory } from './options.ts';
import { asDeviceProvider, type DeviceProvider, type RecordingDeviceProvider, type StorageDeviceProvider } from './provider.ts';
import { bootRequest, rollback, unclosedSessions, warmSession, WarmedSessions } from './warm.ts';

const DEVICE_VARIABLE = 'E2E_DEVICE';
const ATTACH_HINT = 'run inside a holding session with `AGENT_DEVICE_SESSION=<name>`';

interface ListedDevice {
  readonly id: string;
  readonly name: string;
  readonly booted: boolean;
  readonly claimedBy?: string | undefined;
}

type DeviceInventory = (signal: AbortSignal) => Promise<ListedDevice[]>;

export async function listDevices(client: AgentDeviceClient, platform: MobilePlatform, signal: AbortSignal): Promise<ListedDevice[]> {
  const inventory: unknown = await runCommand('devices', () => client.devices.list({ platform }), signal);
  if (!Array.isArray(inventory)) return [];
  return inventory
    .filter(
      (device): device is { id: string; name?: unknown; booted?: unknown; claimedBy?: { session?: unknown } } =>
        typeof device === 'object' &&
        device !== null &&
        (device as { platform?: unknown }).platform === platform &&
        typeof (device as { id?: unknown }).id === 'string',
    )
    .map((device) => {
      const claimedBy = device.claimedBy?.session;
      return obj({
        id: device.id,
        name: typeof device.name === 'string' ? device.name : device.id,
        booted: device.booted === true,
        claimedBy: typeof claimedBy === 'string' ? claimedBy : undefined,
      });
    });
}

export async function bindConfiguredDevices(
  devices: readonly string[],
  platform: MobilePlatform,
  list: () => Promise<readonly ListedDevice[]>,
): Promise<SlotBinding[]> {
  if (devices.every(readsAsDeviceId)) return devices.map((device) => ({ device }));
  const ids = new Map(
    (await list())
      .filter((device) => device.booted || platform !== 'android')
      .map((device) => [device.id.toLowerCase(), device.id]),
  );
  return devices.map((device) => {
    const id = ids.get(device.toLowerCase());
    return id === undefined ? { device } : { deviceId: id };
  });
}

function byId(binding: SlotBinding, deviceId: string): SlotBinding {
  const { device: _name, ...rest } = binding;
  return { ...rest, deviceId };
}

export function isDeviceList(device: unknown): device is readonly string[] {
  return Array.isArray(device);
}

function namedDevice(device: unknown): string {
  if (typeof device !== 'string' || device.trim() === '') {
    throw new ConfigurationError('INVALID_CONFIG', 'mobile: `device` names a simulator, emulator, or phone by name, UDID, or serial, and must not be blank; omit it to use every booted one');
  }
  return device;
}

function isHeld(binding: SlotBinding, held: ReadonlySet<string>): boolean {
  return binding.deviceId !== undefined && held.has(binding.deviceId);
}

export function isLocal(binding: SlotBinding): boolean {
  return binding.daemon === undefined && binding.client === undefined && binding.leaseId === undefined;
}

interface LocalSource {
  readonly size?: number | undefined;
  bind(info: PoolPrepareInfo): Promise<readonly SlotBinding[]>;
  candidates(signal: AbortSignal, taken: ReadonlySet<string>): Promise<readonly SlotBinding[]>;
}

type SessionNamer = (runId: string, slot: number, targetName: string) => string;

interface AcquireOptions {
  readonly primary?: boolean;
  readonly device?: string | undefined;
  readonly reserve?: (device: string) => boolean;
}

class ConfiguredDevices implements LocalSource {
  readonly size: number;

  constructor(
    private readonly devices: readonly string[],
    private readonly platform: MobilePlatform,
    private readonly inventory: DeviceInventory,
  ) {
    this.size = devices.length;
  }

  async bind(info: PoolPrepareInfo): Promise<readonly SlotBinding[]> {
    return bindConfiguredDevices(this.devices.slice(0, Math.min(info.slots, this.size)), this.platform, () => this.inventory(info.signal));
  }

  async candidates(signal: AbortSignal, taken: ReadonlySet<string>): Promise<readonly SlotBinding[]> {
    const bindings = await bindConfiguredDevices(this.devices, this.platform, () => this.inventory(signal));
    return bindings.filter((binding) => !taken.has(deviceKey(binding) ?? ''));
  }
}

function formatListedDevice(device: Pick<ListedDevice, 'id' | 'name'>): string {
  return device.name === device.id ? device.name : `${device.name} (${device.id})`;
}

function isCi(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env['CI']?.trim().toLowerCase();
  return value !== undefined && value !== '' && value !== '0' && value !== 'false';
}

class BootedDevices implements LocalSource {
  constructor(
    private readonly platform: MobilePlatform,
    private readonly inventory: DeviceInventory,
    private readonly session: SessionNamer,
  ) {}

  async bind(info: PoolPrepareInfo): Promise<readonly SlotBinding[]> {
    const booted = await this.booted(info.signal);
    const own = new Set(Array.from({ length: info.slots }, (_, slot) => this.session(info.runId, slot, info.targetName)));
    const held = booted.filter((device) => device.claimedBy !== undefined && !own.has(device.claimedBy));
    const free = booted.filter((device) => !held.includes(device));
    const heldBy = held.map((device) => `${formatListedDevice(device)} by session "${device.claimedBy}"`).join(', ');
    if (free.length === 0 && held.length > 0) {
      const ways = ['boot another one', 'close a holding session', 'name the device in the target\'s `device` option'];
      if (held.some((device) => isUserSession(device.claimedBy!))) ways.push(ATTACH_HINT);
      throw new EngineError(
        'ENGINE_FAILURE',
        `every booted ${this.platform} device is held by another agent-device session (${heldBy}); ${ways.slice(0, -1).join(', ')}, or ${ways.at(-1)!}`,
        { retryable: false },
      );
    }
    if (free.length === 0) {
      info.log(`no booted ${this.platform} device; agent-device boots a shut-down one (iPhone over iPad over Apple TV on iOS, phone or tablet over TV on Android, then newest OS, then name)`);
      return [{}];
    }
    const eligible = free.filter((device) => !info.reservedDevices?.has(reservationId(this.platform, device.id)));
    if (isCi(info.env) && eligible.length > info.slots) {
      const devices = eligible.map(formatListedDevice).join(', ');
      throw new ConfigurationError(
        'INVALID_CONFIG',
        `${eligible.length} free booted ${this.platform} device(s) match, but this run only needs ${info.slots} worker slot(s) (${devices}); in CI, set \`device\` on the target or pass \`--device\` (\`E2E_DEVICE\`) to choose one (fewer runnable work units reduce slots below \`workers\`)`,
      );
    }
    if (eligible.length === 0) {
      return free.slice(0, info.slots).map((device) => ({ deviceId: device.id }));
    }
    const chosen = eligible.slice(0, info.slots);
    const skipped = held.length === 0 ? '' : `, skipping ${held.length} held by another agent-device session (${heldBy})`;
    const others = eligible.slice(chosen.length);
    const extra = others.length === 0
      ? ''
      : ` (other free booted device(s): ${others.map(formatListedDevice).join(', ')}; set \`device\` or pass \`--device\` to choose one)`;
    info.log(`${booted.length} booted ${this.platform} device(s)${skipped}; driving ${chosen.length}: ${chosen.map(formatListedDevice).join(', ')}${extra}`);
    return chosen.map((device) => ({ deviceId: device.id }));
  }

  async candidates(signal: AbortSignal, taken: ReadonlySet<string>): Promise<readonly SlotBinding[]> {
    const booted = await this.booted(signal);
    if (booted.length === 0) return taken.size === 0 ? [{}] : [];
    return booted.filter((device) => !taken.has(device.id)).map((device) => ({ deviceId: device.id }));
  }

  private async booted(signal: AbortSignal): Promise<ListedDevice[]> {
    return (await this.inventory(signal)).filter((device) => device.booted);
  }
}

class TakenDevice extends Error {
  kept: MobileResource | undefined;

  constructor(
    readonly deviceId: string,
    readonly holder: string,
    readonly refusal: Error,
    readonly passing: boolean,
    readonly holderSession?: string,
  ) {
    super(`device ${deviceId} is held by ${holder}`, { cause: refusal });
  }
}

async function closeWarmed(
  sessions: WarmedSessions,
  { signal, timeoutMs }: EngineDisposeOptions,
  report: { readonly heldDevices: boolean; readonly rollback: boolean; readonly log: (line: string) => void },
): Promise<void> {
  const closes = await sessions.close(signal, timeoutMs);
  const unclosed = unclosedSessions(closes);
  if (unclosed !== undefined && report.heldDevices) {
    throw new EngineError('ENGINE_FAILURE', `${unclosed}. Release each held device with \`npx agent-device close --session <name>\``, { retryable: false });
  }
  if (unclosed !== undefined && report.rollback) throw new EngineError('ENGINE_FAILURE', unclosed, { retryable: false });
  for (const { session, reason } of closes) {
    if (reason === null) report.log(`agent-device close timed out for session "${session}"`);
  }
}

export class DevicePool {
  private readonly local: LocalSource | undefined;
  readonly provider: DeviceProvider | undefined;
  private readonly inventory: DeviceInventory;

  constructor(
    private readonly options: MobileOptions,
    private readonly createClient: ClientFactory,
  ) {
    this.inventory = async (signal) => {
      const devices = await listDevices(this.createClient(this.options.session ?? 'e2e-inventory'), options.platform, signal);
      return this.reclaimDeadSessions(devices);
    };
    const { device } = options;
    const local = device === undefined || typeof device === 'string' || isDeviceList(device);
    this.provider = local ? undefined : asDeviceProvider(device);
    this.local = local ? this.localSource(device) : undefined;
  }

  get drivesLocalDevices(): boolean {
    return this.local !== undefined;
  }

  reservations(ids: readonly string[] = []): ReadonlySet<string> {
    return new Set(ids.map((id) => reservationId(this.options.platform, id)));
  }

  launchDevice(overrides: object | undefined): string | undefined {
    if (overrides === undefined) return undefined;
    rejectUnknownOptions('mobile launch', overrides, ['device']);
    if (!('device' in overrides) || typeof overrides.device !== 'string' || overrides.device.trim() === '') {
      throw new TestError('INVALID_ARGUMENT', 'mobile launch needs a non-empty device name or id');
    }
    if (!this.drivesLocalDevices) throw new ConfigurationError('UNSUPPORTED_CAPABILITY', 'cannot select a local device on a leased target');
    return overrides.device;
  }

  private localSource(device: string | readonly string[] | undefined): LocalSource {
    const { platform } = this.options;
    if (device === undefined) return new BootedDevices(platform, this.inventory, (runId, slot, targetName) => this.sessionFor(runId, slot, targetName));
    if (typeof device === 'string') return new ConfiguredDevices([namedDevice(device)], platform, this.inventory);
    if (device.length === 0) {
      throw new ConfigurationError(
        'INVALID_CONFIG',
        'mobile: `device` is an empty pool; name at least one simulator or emulator, or omit it to use every booted one',
      );
    }
    return new ConfiguredDevices(device.map(namedDevice), platform, this.inventory);
  }

  private runSource(named = process.env[DEVICE_VARIABLE]): LocalSource | undefined {
    if (named === undefined || named.trim() === '' || this.local === undefined) return this.local;
    return new ConfiguredDevices([named], this.options.platform, this.inventory);
  }

  get recorder(): RecordingDeviceProvider | undefined {
    return this.provider?.record === undefined ? undefined : (this.provider as RecordingDeviceProvider);
  }

  get storageProvider(): StorageDeviceProvider | undefined {
    return this.provider?.storage === undefined ? undefined : (this.provider as StorageDeviceProvider);
  }

  sessionFor(runId: string, slot: number, targetName: string): string {
    return `${this.prefix}-${OWNER}${ownedTail(runId, slot, targetName)}`;
  }

  contextSessionFor(session: string): string {
    const owned = ownedSession(session, this.prefix);
    const context = `-ctx-${randomUUID().slice(0, 8)}`;
    return `${this.prefix}-${OWNER}${owned?.tail ?? ''}${context}`;
  }

  private get prefix(): string {
    const trimmed = this.options.session?.trim();
    return trimmed === undefined || trimmed === '' ? 'e2e' : trimmed;
  }

  private async reclaimDeadSessions(devices: ListedDevice[]): Promise<ListedDevice[]> {
    if (this.local === undefined || !ambientDaemonIsLocal()) return devices;
    const stale = new Set<string>();
    for (const device of devices) {
      if (device.claimedBy !== undefined && isDeadOwnedSession(device.claimedBy, this.prefix)) stale.add(device.claimedBy);
    }
    if (stale.size === 0) return devices;
    const freed = new Set<string>();
    await Promise.all(
      [...stale].map(async (session) => {
        try {
          await this.createClient(session).sessions.close();
          freed.add(session);
        } catch {
        }
      }),
    );
    if (freed.size === 0) return devices;
    return devices.map((device) => (device.claimedBy !== undefined && freed.has(device.claimedBy) ? { id: device.id, name: device.name, booted: device.booted } : device));
  }

  async prepareLocal(info: PoolPrepareInfo): Promise<EngineProvisionResult<MobileResource>> {
    const source = this.runSource(info.device);
    if (source === undefined) throw new EngineError('ENGINE_FAILURE', 'a device provider\'s target prepares through its leases, not the local pool', { retryable: false });
    const slots = Math.min(info.slots, source.size ?? info.slots);
    if (slots <= 0) return {};
    const sessions = new WarmedSessions(info.log);
    const report = { heldDevices: this.options.session === undefined, log: info.log };
    try {
      const resources = await this.placeAll(sessions, source, { ...info, slots });
      const ids = resources.map(({ binding }) => deviceKey(binding)).filter((id): id is string => id !== undefined);
      return {
        resources,
        reservedResources: [...this.reservations(ids)],
        dispose: (options) => closeWarmed(sessions, options, { ...report, rollback: false }),
      };
    } catch (cause) {
      throw await rollback(cause, (options) => closeWarmed(sessions, options, { ...report, rollback: true }), info.log);
    }
  }

  private async placeAll(sessions: WarmedSessions, source: LocalSource, info: PoolPrepareInfo): Promise<MobileResource[]> {
    const bindings = [...(await source.bind(info))];
    const own = new Set(bindings.map((_, slot) => this.sessionFor(info.runId, slot, info.targetName)));
    const taken = new Set<string>();
    const resources: MobileResource[] = [];
    let slot = 0;
    while (slot < bindings.length) {
      const configured = deviceKey(bindings[slot]!);
      try {
        resources[slot] = await this.place(sessions, slot, bindings, info);
        slot++;
      } catch (cause) {
        if (!(cause instanceof TakenDevice)) throw cause;
        if (info.device !== undefined) throw new ConfigurationError('UNSUPPORTED_CAPABILITY', cause.refusal.message, { cause: cause.refusal });
        taken.add(cause.deviceId);
        if (configured !== undefined) taken.add(configured);
        info.log(`${cause.deviceId} is held by ${cause.holder}; trying the next free device`);
        const driven = new Set(bindings.filter((_, other) => other !== slot).map((binding) => deviceKey(binding) ?? ''));
        const held = await this.heldDevices(info.signal, own);
        const next = (await source.candidates(info.signal, taken)).find((binding) => {
          const key = deviceKey(binding) ?? '';
          return (
            !driven.has(key) &&
            !isHeld(binding, held) &&
            !(key !== '' && info.reservedDevices?.has(reservationId(this.options.platform, key)) === true)
          );
        });
        if (next !== undefined) {
          if (cause.kept !== undefined) await sessions.abandon(cause.kept.session, info.signal);
          info.log(`slot ${slot} drives ${deviceLabel(next)} instead`);
          bindings[slot] = next;
        } else if (cause.passing && cause.kept !== undefined) {
          info.log(`slot ${slot} keeps ${cause.deviceId}: no other device is free, and the claim ends with its command, so the worker's start tries it again`);
          resources[slot] = cause.kept;
          slot++;
        } else if (bindings.length > 1) {
          bindings.splice(slot, 1);
          info.log(`no other device is free for slot ${slot}; the run goes on with ${bindings.length} worker(s)`);
        } else {
          if (cause.refusal instanceof ConfigurationError) throw cause.refusal;
          const ways = cause.holderSession !== undefined && isUserSession(cause.holderSession) ? `boot another one, name a free device, or ${ATTACH_HINT}` : 'boot another one, or name a free device';
          throw new EngineError(
            'ENGINE_FAILURE',
            `${cause.refusal.message.replace(/\.$/, '')}; no other ${this.options.platform} device in the pool is free for worker slot ${slot}: ${ways}`,
            { retryable: false, cause: cause.refusal },
          );
        }
      }
    }
    return resources;
  }

  private async place(sessions: WarmedSessions, slot: number, bindings: SlotBinding[], info: PoolPrepareInfo): Promise<MobileResource> {
    let binding = bindings[slot]!;
    if (binding.deviceId === undefined) {
      binding = await this.identify(binding, info.signal, info.log, sessions);
      bindings[slot] = binding;
    }
    const key = deviceKey(binding);
    if (key !== undefined && info.reservedDevices?.has(reservationId(this.options.platform, key))) {
      const refusal = new ConfigurationError('UNSUPPORTED_CAPABILITY', `device ${key} is reserved for a worker in this run`);
      throw new TakenDevice(key, 'a worker in this run', refusal, false);
    }
    const session = this.sessionFor(info.runId, slot, info.targetName);
    const resource: MobileResource = { binding: obj({ ...binding, device: info.device ?? binding.device, session }), session, runId: info.runId, targetName: info.targetName };
    try {
      await this.warm(sessions, slot, bindings.length, binding, session, info);
    } catch (cause) {
      if (cause instanceof TakenDevice) {
        if (cause.passing) cause.kept = resource;
        else await sessions.abandon(session, info.signal);
      }
      throw cause;
    }
    return resource;
  }

  private async heldDevices(signal: AbortSignal, own: ReadonlySet<string>): Promise<ReadonlySet<string>> {
    return new Set((await this.inventory(signal)).filter((device) => device.claimedBy !== undefined && !own.has(device.claimedBy)).map((device) => device.id));
  }

  private async identify(binding: SlotBinding, signal: AbortSignal, log: (line: string) => void, sessions?: WarmedSessions): Promise<SlotBinding> {
    if (binding.device !== undefined && readsAsDeviceId(binding.device)) return byId(binding, binding.device);
    if (binding.device !== undefined) {
      const name = binding.device.toLowerCase();
      const booted = (await this.inventory(signal)).filter((device) => device.booted && device.name.toLowerCase() === name);
      if (booted.length === 1) return byId(binding, booted[0]!.id);
    }
    const session = `${this.prefix}-${OWNER}-boot-${randomUUID().slice(0, 8)}`;
    const client = this.createClient(session, binding);
    const label = deviceLabel(binding) ?? `a ${this.options.platform} device`;
    log(`booting ${label} to learn its id`);
    let boot: Promise<{ readonly id?: unknown }> | undefined;
    const close = async (): Promise<void> => {
      await client.sessions.close().catch(() => undefined);
    };
    try {
      const booted = await runCommand('boot', () => (boot = client.devices.boot(bootRequest(deviceSelection(this.options.platform, binding)))), signal);
      return typeof booted.id === 'string' && booted.id !== '' ? byId(binding, booted.id) : binding;
    } finally {
      if (signal.aborted && boot !== undefined && sessions !== undefined) {
        sessions.abandonBoot(boot, client, session);
      } else {
        await close();
        if (signal.aborted && boot !== undefined) void boot.then(close, close);
      }
    }
  }

  async acquire(session: string, skip: ReadonlySet<string>, signal: AbortSignal, log: (line: string) => void, { primary = false, device, reserve }: AcquireOptions = {}): Promise<SlotBinding | undefined> {
    if (device !== undefined && skip.has(reservationId(this.options.platform, device))) return undefined;
    const source = primary || device !== undefined ? this.runSource(device) : this.local;
    if (source === undefined) return undefined;
    const held = await this.heldDevices(signal, new Set([session]));
    const reserved = (id: string | undefined): boolean => id === undefined || reserve === undefined || reserve(id);
    for (const candidate of await source.candidates(signal, skip)) {
      if (isHeld(candidate, held)) continue;
      const named = deviceKey(candidate);
      if (!reserved(named)) continue;
      const binding = candidate.deviceId === undefined ? await this.identify(candidate, signal, log) : candidate;
      const id = deviceKey(binding);
      if (id !== undefined && (skip.has(id) || skip.has(reservationId(this.options.platform, id)))) continue;
      if (isHeld(binding, held)) continue;
      if (id !== named && !reserved(id)) continue;
      return obj({ ...binding, session });
    }
    return undefined;
  }

  private async warm(sessions: WarmedSessions, slot: number, slots: number, binding: SlotBinding, session: string, info: PoolPrepareInfo): Promise<void> {
    const movable = binding.deviceId !== undefined;
    const progress = { booted: false };
    try {
      await warmSession(sessions, this.createClient(session, binding), { platform: this.options.platform, binding, session, slot, slots, movable }, info, progress);
    } catch (cause) {
      const holder = movable ? deviceHolder(cause) : undefined;
      if (holder === undefined || binding.deviceId === undefined || !(cause instanceof Error)) throw cause;
      throw new TakenDevice(binding.deviceId, `agent-device session "${holder}"`, cause, progress.booted && isShortLivedClaim(cause), holder);
    }
  }
}

const HOST = createHash('sha256').update(hostname()).digest('hex').slice(0, 6);

const OWNER = `h${HOST}-p${process.pid}`;

const OWNED_TAIL = /^-h([0-9a-f]{6})-p([1-9]\d*)(-[A-Za-z0-9._]+-t[0-9a-f]{8}-\d+)(?:-ctx-[0-9a-f]{8})?$/;

function ownedTail(runId: string, slot: number, targetName: string): string {
  const target = createHash('sha256').update(targetName).digest('hex').slice(0, 8);
  return `-${runId.replaceAll(/[^A-Za-z0-9._]/g, '_')}-t${target}-${String(slot)}`;
}

interface SessionOwner {
  readonly host: string;
  readonly pid: number;
}

function ownedSession(session: string, prefix: string): (SessionOwner & { readonly tail: string }) | undefined {
  if (!session.startsWith(`${prefix}-h`)) return undefined;
  const match = OWNED_TAIL.exec(session.slice(prefix.length));
  return match === null ? undefined : { host: match[1]!, pid: Number(match[2]), tail: match[3]! };
}

const SCRATCH_TAIL = /^-h([0-9a-f]{6})-p([1-9]\d*)-(?:boot|ctx)-[0-9a-f]{8}$/;

function sessionOwner(session: string, prefix: string): SessionOwner | undefined {
  const owned = ownedSession(session, prefix);
  if (owned !== undefined) return owned;
  if (!session.startsWith(`${prefix}-h`)) return undefined;
  const scratch = SCRATCH_TAIL.exec(session.slice(prefix.length));
  return scratch === null ? undefined : { host: scratch[1]!, pid: Number(scratch[2]) };
}

const ANY_OWNED = /^.+-h[0-9a-f]{6}-p[1-9]\d*(?:-[A-Za-z0-9._]+-t[0-9a-f]{8}-\d+(?:-ctx-[0-9a-f]{8})?|-(?:boot|ctx)-[0-9a-f]{8})$/;

export function isOwnedShape(session: string): boolean {
  return ANY_OWNED.test(session);
}

function isUserSession(session: string): boolean {
  return !isOwnedShape(session) && !session.startsWith('transient:');
}

export function ambientDaemonIsLocal(): boolean {
  return (process.env['AGENT_DEVICE_DAEMON_BASE_URL'] ?? '').trim() === '';
}

function isDeadOwnedSession(session: string, prefix: string): boolean {
  const owner = sessionOwner(session, prefix) ?? sessionOwner(session, 'e2e');
  if (owner === undefined || owner.host !== HOST) return false;
  const { pid } = owner;
  if (!Number.isSafeInteger(pid) || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === 'ESRCH';
  }
}
