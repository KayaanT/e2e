import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export const UNRELEASED = 'unreleased';

export type Identity = { group: number; start: string; command: string };
type Member = [pid: number, Pick<Identity, 'group' | 'start'>];

export interface Daemon {
  readonly pid: number;
  readonly identity: Identity;
  readonly others: readonly Member[];
}

export async function registeredDaemon(stateDir: string, signal?: AbortSignal): Promise<Daemon | undefined> {
  for (const deadline = Date.now() + 5000; daemonPid(stateDir) === undefined && existsSync(stateDir) && Date.now() < deadline;) {
    if (signal?.aborted) break;
    await sleep(200);
  }
  const pid = daemonPid(stateDir);
  if (pid === undefined) return undefined;
  const identity = await identify(pid);
  if (identity === undefined || !await startedFor(pid, stateDir)) return undefined;
  const read = identity.group === pid ? await members(pid) : [];
  if (!await same(pid, identity)) return undefined;
  return { pid, identity, others: read };
}

export async function reap({ pid, identity, others }: Daemon, graceMs: number): Promise<void> {
  if (!await exited(pid, graceMs) && await same(pid, identity)) {
    try { process.kill(pid, 'SIGTERM'); } catch { }
    if (!await exited(pid, 5000) && await same(pid, identity)) try { process.kill(pid, 'SIGKILL'); } catch { }
  }
  if (identity.group !== pid) return;
  const ours = async () => (await Promise.all([[pid, identity] as Member, ...others].map(([member, then]) => same(member, then)))).includes(true);
  if (!await ours()) return;
  try { process.kill(-pid, 'SIGINT'); } catch { return; }
  if (!await exited(-pid, 5000) && await ours()) try { process.kill(-pid, 'SIGKILL'); } catch { }
}

export async function shimRunning(dir: string): Promise<boolean> {
  for (const entry of (await readdir(dir).catch(() => [])).filter((name) => name.startsWith('argent-xcodebuild-'))) {
    const state: unknown = await readFile(path.join(dir, entry, 'state.json'), 'utf8').then(JSON.parse).catch(() => undefined);
    for (const pid of isRecord(state) ? [state['pid'], state['janitor']] : []) {
      if (typeof pid === 'number' && alive(pid)) return true;
    }
  }
  return false;
}

export async function identify(pid: number): Promise<Identity | undefined> {
  try {
    if (process.platform === 'linux') {
      const fields = procStat(await readFile(`/proc/${pid}/stat`, 'utf8'));
      if (fields[0] === 'Z') return undefined;
      return { group: Number(fields[2]), start: fields[19] ?? '', command: (await readFile(`/proc/${pid}/cmdline`, 'utf8')).replaceAll('\0', ' ') };
    }
    const { stdout } = await exec('ps', ['-o', 'pgid=,lstart=,command=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C' } });
    const match = /^\s*(\d+)\s+(.{24})\s+(.*)$/s.exec(stdout);
    return match ? { group: Number(match[1]), start: match[2]!, command: match[3]! } : undefined;
  } catch {
    return undefined;
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (pid <= 0 || process.platform !== 'linux') return true;
  try {
    return procStat(readFileSync(`/proc/${pid}/stat`, 'utf8'))[0] !== 'Z';
  } catch {
    return true;
  }
}

function procStat(stat: string): string[] {
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ');
}

async function startedFor(pid: number, stateDir: string): Promise<boolean> {
  const variable = `AGENT_DEVICE_STATE_DIR=${stateDir}`;
  try {
    if (process.platform === 'linux') return (await readFile(`/proc/${pid}/environ`, 'utf8')).split('\0').includes(variable);
    const { stdout } = await exec('ps', ['-ww', '-E', '-o', 'command=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C' } });
    return ` ${stdout.trim()} `.includes(` ${variable} `);
  } catch {
    return false;
  }
}

async function members(group: number): Promise<Member[]> {
  try {
    if (process.platform === 'linux') {
      const found: Member[] = [];
      for (const entry of await readdir('/proc')) {
        const pid = Number(entry);
        if (!Number.isInteger(pid) || pid === group) continue;
        try {
          const fields = procStat(await readFile(`/proc/${pid}/stat`, 'utf8'));
          if (Number(fields[2]) === group) found.push([pid, { group, start: fields[19] ?? '' }]);
        } catch { }
      }
      return found;
    }
    const { stdout } = await exec('ps', ['-A', '-o', 'pid=,pgid=,lstart='], { env: { ...process.env, LC_ALL: 'C' } });
    return stdout.split('\n').flatMap((line): Member[] => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.{24})/.exec(line);
      return match && Number(match[2]) === group && Number(match[1]) !== group ? [[Number(match[1]), { group, start: match[3]! }]] : [];
    });
  } catch {
    return [];
  }
}

async function same(pid: number, then: Pick<Identity, 'group' | 'start'>): Promise<boolean> {
  const now = await identify(pid);
  return now?.start === then.start && now.group === then.group;
}

function daemonPid(stateDir: string): number | undefined {
  try {
    const info: unknown = JSON.parse(readFileSync(path.join(stateDir, 'daemon.json'), 'utf8'));
    return isRecord(info) && typeof info['pid'] === 'number' ? info['pid'] : undefined;
  } catch {
    return undefined;
  }
}

async function exited(pid: number, withinMs: number): Promise<boolean> {
  for (const deadline = Date.now() + withinMs; ; await sleep(200)) {
    if (!alive(pid)) return true;
    if (Date.now() >= deadline) return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
