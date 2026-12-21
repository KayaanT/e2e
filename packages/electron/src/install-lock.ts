import { randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { sleep } from '@e2e-dev/core/engine';

export function installLockPath(directory: string): string {
  return path.join(directory, '.e2e-install.lock');
}

export const INCOMPLETE_INSTALL = '.e2e-install.incomplete';

const RETRY_MS = 50;
const STALE_MS = 10_000;

interface Watched {
  readonly state: string;
  readonly polls: number;
}

function watch(seen: Watched, file: string): Watched {
  const state = lockState(file);
  return { state, polls: state === seen.state ? seen.polls + 1 : 0 };
}

function abandoned(seen: Watched): boolean {
  return holderExited(seen.state) || seen.polls * RETRY_MS >= STALE_MS;
}

export async function holdInstallLock(lockPath: string, onWait: () => void): Promise<() => void> {
  const token = `${holderHost()} ${process.pid} ${randomUUID()}`;
  let lock: Watched = { state: '', polls: 0 };
  let turn: Watched = { state: '', polls: 0 };
  let waited = false;
  for (;;) {
    if (claim(lockPath, token)) {
      const heartbeat = setInterval(() => {
        if (readLock(lockPath) === token) touch(lockPath);
      }, STALE_MS / 4);
      heartbeat.unref();
      return () => {
        clearInterval(heartbeat);
        if (readLock(lockPath) === token) rmSync(lockPath, { force: true });
      };
    }
    lock = watch(lock, lockPath);
    turn = watch(turn, `${lockPath}.break`);
    if (abandoned(lock) && breakAbandoned(lockPath, lock, turn)) continue;
    if (!waited) onWait();
    waited = true;
    await sleep(RETRY_MS);
  }
}

function claim(lockPath: string, token: string): boolean {
  let fd: number;
  try {
    fd = openSync(lockPath, 'wx', 0o600);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw cause;
  }
  try {
    writeFileSync(fd, token);
  } catch (cause) {
    rmSync(lockPath, { force: true });
    throw cause;
  } finally {
    closeSync(fd);
  }
  return true;
}

function holderHost(): string {
  try {
    return `${hostname()}/${readlinkSync('/proc/self/ns/pid')}`;
  } catch {
    return hostname();
  }
}

function touch(lockPath: string): void {
  const now = new Date();
  try {
    utimesSync(lockPath, now, now);
  } catch {
  }
}

function readLock(lockPath: string): string | undefined {
  try {
    return readFileSync(lockPath, 'utf8');
  } catch {
    return undefined;
  }
}

function lockState(lockPath: string): string {
  try {
    return `${readLock(lockPath) ?? ''} ${statSync(lockPath).mtimeMs}`;
  } catch {
    return '';
  }
}

function holderExited(state: string): boolean {
  const [host, pid] = state.split(' ');
  return host === holderHost() && pid !== undefined && /^\d+$/.test(pid) && !running(Number(pid));
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function breakAbandoned(lockPath: string, lock: Watched, turn: Watched): boolean {
  const breaker = `${lockPath}.break`;
  if (!claim(breaker, `${holderHost()} ${process.pid} ${randomUUID()}`)) {
    if (abandoned(turn) && lockState(breaker) === turn.state) rmSync(breaker, { force: true });
    return false;
  }
  try {
    if (lockState(lockPath) === lock.state) rmSync(lockPath, { force: true });
    return true;
  } finally {
    rmSync(breaker, { force: true });
  }
}
