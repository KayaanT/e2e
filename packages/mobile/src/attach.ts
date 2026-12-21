import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { ConfigurationError, EngineError, type EngineProvisionResult } from '@e2e-dev/core/engine';
import { reservationId, type MobileResource, type PoolPrepareInfo } from './bindings.ts';
import { isDaemonUnavailable, runCommand } from './errors.ts';
import { obj } from './objects.ts';
import type { AgentDeviceClient } from './options.ts';
import { isOwnedShape } from './pool.ts';
import type { MobileRuntime } from './worker.ts';

const DEVICE_VARIABLE = 'E2E_DEVICE';
const SESSION_VARIABLE = 'AGENT_DEVICE_SESSION';
const ATTACHED_CLAIMS = Symbol.for('e2e.mobile.attachedSessions');

interface ClaimEntry {
  readonly owner: string;
  refs: number;
  busy: boolean;
}

function attachedClaims(): Map<string, ClaimEntry> {
  const store = globalThis as { [ATTACHED_CLAIMS]?: Map<string, ClaimEntry> };
  return (store[ATTACHED_CLAIMS] ??= new Map());
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

function daemonScope(): string {
  const url = nonBlank(process.env['AGENT_DEVICE_DAEMON_BASE_URL']);
  if (url !== undefined) return url.replace(/\/+$/, '');
  const stateDir = nonBlank(process.env['AGENT_DEVICE_STATE_DIR']);
  const home = nonBlank(process.env['HOME']) ?? homedir();
  const raw = stateDir ?? path.join(home, '.agent-device');
  const resolved = path.resolve(raw === '~' || raw.startsWith('~/') ? path.join(home, raw.slice(1)) : raw);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

interface OpenSession {
  readonly name: string;
  readonly address: string;
  readonly platform: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly kind: string | undefined;
}

export interface AttachedSession extends OpenSession {
  readonly requested: string;
}

interface AttachContext {
  readonly device?: string | undefined;
  readonly reservedDevices?: ReadonlySet<string> | undefined;
  readonly targetName?: string | undefined;
}

async function listSessions(client: AgentDeviceClient, signal: AbortSignal): Promise<OpenSession[]> {
  const listed: unknown = await runCommand('session list', () => client.sessions.list(), signal);
  if (!Array.isArray(listed)) return [];
  return listed.flatMap((entry: unknown): OpenSession[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { name, address, device } = entry as { name?: unknown; address?: unknown; device?: unknown };
    if (typeof name !== 'string' || typeof device !== 'object' || device === null) return [];
    const { id, name: deviceName, platform, kind } = device as { id?: unknown; name?: unknown; platform?: unknown; kind?: unknown };
    if (typeof id !== 'string' || typeof platform !== 'string') return [];
    return [{
      name,
      address: typeof address === 'string' && address !== '' ? address : name,
      platform,
      deviceId: id,
      deviceName: typeof deviceName === 'string' && deviceName !== '' ? deviceName : id,
      kind: typeof kind === 'string' ? kind : undefined,
    }];
  });
}

function listedSession(session: OpenSession): string {
  return `"${session.address}" (${session.deviceName})`;
}

function matchSession(requested: string, open: readonly OpenSession[]): OpenSession | undefined {
  const byAddress = open.find((entry) => entry.address === requested);
  if (byAddress !== undefined) return byAddress;
  const byName = open.filter((entry) => entry.name === requested);
  if (byName.length > 1) {
    throw new EngineError(
      'ENGINE_FAILURE',
      `${byName.length} open agent-device sessions are named "${requested}" (${byName.map(listedSession).join(', ')}); pass one by its address`,
      { retryable: false },
    );
  }
  return byName[0];
}

export async function attachTarget(runtime: MobileRuntime, signal: AbortSignal, context: AttachContext = {}): Promise<AttachedSession | undefined> {
  if (!runtime.pool.drivesLocalDevices) return undefined;
  const explicit = nonBlank(process.env[SESSION_VARIABLE]);
  const requested = explicit ?? nonBlank(runtime.options.session);
  if (requested === undefined) return undefined;
  let open: OpenSession[];
  try {
    const listing = requested === 'e2e-inventory' ? 'e2e-session-list' : 'e2e-inventory';
    open = await listSessions(runtime.createClient(listing), signal);
  } catch (cause) {
    if (explicit === undefined && !signal.aborted && isDaemonUnavailable(cause)) return undefined;
    throw cause;
  }
  const { platform } = runtime.options;
  const eligible = explicit === undefined ? open.filter((entry) => entry.platform === platform) : open;
  const matched = matchSession(requested, eligible);
  if (matched === undefined) {
    if (explicit === undefined) return undefined;
    const candidates = open.filter((entry) => entry.platform === platform && !isOwnedShape(entry.address));
    const listed = candidates.length === 0 ? `no ${platform} session is open` : `open ${platform} sessions: ${candidates.map(listedSession).join(', ')}`;
    throw new EngineError(
      'ENGINE_FAILURE',
      `agent-device session "${requested}" (AGENT_DEVICE_SESSION) is not open (${listed}); open it first (\`npx agent-device open <app> --session ${requested}\`), or unset AGENT_DEVICE_SESSION`,
      { retryable: false },
    );
  }
  if ([matched.address, matched.name].some(isOwnedShape)) {
    throw new ConfigurationError('INVALID_CONFIG', `cannot attach to "${matched.address}" because it is a session an e2e run opened for itself; name a session you opened`);
  }
  if (matched.platform !== platform) {
    const target = context.targetName === undefined ? `this ${platform} target` : `target "${context.targetName}" (${platform})`;
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `agent-device session "${requested}" runs on ${matched.deviceName}, an ${matched.platform} device, but ${target} drives ${platform}; pick an ${matched.platform} target with --target, or attach an ${platform} session`,
    );
  }
  const pinned = context.device ?? nonBlank(process.env[DEVICE_VARIABLE]);
  if (pinned !== undefined && pinned.toLowerCase() !== matched.deviceId.toLowerCase() && pinned.toLowerCase() !== matched.deviceName.toLowerCase()) {
    const source = context.device === undefined ? 'E2E_DEVICE (e2e run --device) names' : 'the launch names';
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `agent-device session "${requested}" runs on ${matched.deviceName} (${matched.deviceId}), but ${source} device "${pinned}"; drop one of the two`,
    );
  }
  if (context.reservedDevices?.has(reservationId(platform, matched.deviceId))) {
    throw new ConfigurationError(
      'UNSUPPORTED_CAPABILITY',
      `agent-device session "${requested}" runs on ${matched.deviceName}, which already runs another target in this run; run one target with --target`,
    );
  }
  return { ...matched, requested };
}

export function claimAttached(
  address: string,
  owner: string,
  kind: 'provision' | 'worker',
  label = address,
): () => void {
  const claims = attachedClaims();
  const key = `${daemonScope()}\0${address}`;
  const existing = claims.get(key);
  let entry: ClaimEntry;
  if (existing === undefined) {
    entry = { owner, refs: 1, busy: kind === 'worker' };
    claims.set(key, entry);
  } else if (kind === 'worker' && existing.owner === owner && !existing.busy) {
    existing.refs += 1;
    existing.busy = true;
    entry = existing;
  } else {
    throw new ConfigurationError(
      'UNSUPPORTED_CAPABILITY',
      `agent-device session "${label}" is already driven by another active mobile target or session in this process`,
    );
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (kind === 'worker') entry.busy = false;
    entry.refs -= 1;
    if (entry.refs <= 0 && claims.get(key) === entry) claims.delete(key);
  };
}

export function attachedResource(found: AttachedSession, info: { readonly runId: string; readonly targetName?: string | undefined; readonly device?: string | undefined }): MobileResource {
  const binding = obj({ deviceId: found.deviceId, device: info.device ?? found.deviceName, session: found.address, attached: true as const });
  return { binding, session: found.address, runId: info.runId, targetName: info.targetName ?? 'unprepared' };
}

export function prepareAttached(runtime: MobileRuntime, found: AttachedSession, info: PoolPrepareInfo): EngineProvisionResult<MobileResource> {
  info.log(`running inside agent-device session "${found.requested}" on ${found.deviceName}: one worker${info.slots > 1 ? ` (${info.slots} asked)` : ''}, and the session stays open when the run ends`);
  const release = claimAttached(found.address, `${info.runId}\0${info.targetName}`, 'provision', found.requested);
  return {
    resources: [attachedResource(found, info)],
    reservedResources: [...runtime.pool.reservations([found.deviceId])],
    limit: 1,
    dispose: async () => release(),
  };
}
