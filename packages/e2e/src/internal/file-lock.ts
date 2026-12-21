import { randomUUID } from 'node:crypto';
import {
  closeSync,
  openSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { sleep } from '@e2e-dev/core/lib/internal/time';

const LOCK_RETRY_MS = 25;
const LOCK_STALE_MS = 10_000;

export async function withFileLock<T>(
  lockPath: string,
  waitMs: number,
  busy: () => Error,
  work: () => Promise<T>,
): Promise<T> {
  const release = await acquire(lockPath, waitMs, busy);
  try {
    return await work();
  } finally {
    release();
  }
}

async function acquire(lockPath: string, waitMs: number, busy: () => Error): Promise<() => void> {
  const token = lockToken();
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (claim(lockPath, token)) {
      const heartbeat = setInterval(() => {
        if (readLock(lockPath) === token) touch(lockPath);
      }, LOCK_STALE_MS / 4);
      return () => {
        clearInterval(heartbeat);
        if (readLock(lockPath) === token) rmSync(lockPath, { force: true });
      };
    }
    if (Date.now() > deadline) throw busy();
    if (abandoned(lockPath) && breakAbandoned(lockPath)) continue;
    await sleep(LOCK_RETRY_MS);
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

function lockToken(): string {
  return `${holderHost()} ${process.pid} ${randomUUID()}`;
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

function abandoned(lockPath: string): boolean {
  const [host, pid] = (readLock(lockPath) ?? '').split(' ');
  if (host === holderHost() && pid !== undefined && /^\d+$/.test(pid) && !running(Number(pid))) return true;
  try {
    return Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function breakAbandoned(lockPath: string): boolean {
  const breaker = `${lockPath}.break`;
  if (!claim(breaker, lockToken())) {
    if (abandoned(breaker)) rmSync(breaker, { force: true });
    return false;
  }
  try {
    if (abandoned(lockPath)) rmSync(lockPath, { force: true });
    return true;
  } finally {
    rmSync(breaker, { force: true });
  }
}
