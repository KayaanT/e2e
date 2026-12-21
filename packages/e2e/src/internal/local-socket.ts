import fs from 'node:fs';
import net, { type Socket } from 'node:net';
import type { z } from 'zod';
import { ConfigurationError } from '@e2e-dev/core/lib/internal/errors';

const STALE_LOCK_MS = 10_000;
const PROBE_TIMEOUT_MS = 2_000;
const DEFAULT_MAX_LINE_BYTES = 64 * 1024 * 1024;

export type SocketProbe = 'listening' | 'absent' | 'error';

export function isLockFresh(lockPath: string): boolean {
  const stat = fs.statSync(lockPath, { throwIfNoEntry: false });
  return stat !== undefined && Date.now() - stat.mtimeMs < STALE_LOCK_MS;
}

export interface PrivateDirOptions {
  readonly envVar?: string | undefined;
}

export function ensurePrivateDir(dir: string, options: PrivateDirOptions = {}): string {
  const envHint = options.envVar === undefined ? '' : `, or set ${options.envVar} to a private path`;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST' && code !== 'ENOTDIR') throw cause;
    throw new ConfigurationError('POLICY_DENIED', `${dir} must be a directory, and a file is in the way; remove it${envHint} and run again`, { cause });
  }
  const uid = process.getuid?.();
  if (uid !== undefined) {
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
      throw new ConfigurationError(
        'POLICY_DENIED',
        `${dir} must be a directory only you can open (mode 0700); remove it, fix its permissions${envHint} and run again`,
      );
    }
  }
  return dir;
}

export function probeSocket(socket: string, timeoutMs = PROBE_TIMEOUT_MS, signal?: AbortSignal): Promise<SocketProbe> {
  if (signal?.aborted === true) return Promise.resolve('error');
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status: SocketProbe): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      connection.destroy();
      resolve(status);
    };
    const onAbort = (): void => finish('error');
    const timer = setTimeout(() => finish('error'), timeoutMs);
    timer.unref();
    const connection = net.connect(socket, () => finish('listening'));
    connection.on('error', (cause: NodeJS.ErrnoException) => {
      finish(cause.code === 'ENOENT' || cause.code === 'ECONNREFUSED' ? 'absent' : 'error');
    });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function isSocketListening(socket: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  return (await probeSocket(socket, timeoutMs)) === 'listening';
}

function removeSocket(socket: string): void {
  if (process.platform !== 'win32') fs.rmSync(socket, { force: true });
}

export interface ClaimSocketMessages {
  readonly busy: string;
  readonly staleLock: (lockPath: string) => string;
}

export interface ClaimSocketHooks {
  readonly occupied?: (() => Promise<boolean>) | undefined;
  readonly claimed?: (() => void) | undefined;
}

export async function claimSocket(
  server: net.Server,
  address: { readonly socket: string; readonly lock: string },
  messages: ClaimSocketMessages,
  hooks: ClaimSocketHooks = {},
): Promise<void> {
  const busy = (cause: unknown): ConfigurationError =>
    new ConfigurationError('RUNNER_BUSY', messages.busy, { cause });
  const listen = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const onError = (cause: Error): void => {
        server.off('listening', onListening);
        reject(cause);
      };
      const onListening = (): void => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(address.socket);
    });

  let held: number;
  try {
    held = fs.openSync(address.lock, 'wx', 0o600);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    const made = fs.statSync(address.lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now();
    if (Date.now() - made < STALE_LOCK_MS) throw busy(cause);
    throw new ConfigurationError('RUNNER_BUSY', messages.staleLock(address.lock), { cause });
  }

  try {
    if ((await hooks.occupied?.()) === true) throw busy(undefined);
    try {
      await listen();
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw cause;
      if (process.platform === 'win32' || (await probeSocket(address.socket)) !== 'absent') throw busy(cause);
      removeSocket(address.socket);
      await listen();
    }
    hooks.claimed?.();
  } finally {
    fs.closeSync(held);
    fs.rmSync(address.lock, { force: true });
  }

  const removeOnExit = (): void => {
    if (server.listening) removeSocket(address.socket);
  };
  process.once('exit', removeOnExit);
  server.once('close', () => process.off('exit', removeOnExit));
}

export function parseLine<T>(line: string, schema: z.ZodType<T>): T | undefined {
  try {
    return schema.parse(JSON.parse(line));
  } catch {
    return undefined;
  }
}

export interface ReadSocketLinesOptions {
  readonly maxBytes?: number | undefined;
}

export function readSocketLines(
  socket: Socket,
  receive: (line: string) => boolean,
  options: ReadSocketLinesOptions = {},
): void {
  let chunks: Buffer[] = [];
  let pendingBytes = 0;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_LINE_BYTES;

  const read = (raw: Buffer | string): void => {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8');
    let offset = 0;

    for (;;) {
      const end = chunk.indexOf(0x0a, offset);
      if (end === -1) {
        const rest = offset === 0 ? chunk : chunk.subarray(offset);
        if (rest.length > 0) {
          pendingBytes += rest.length;
          if (pendingBytes > maxBytes) {
            socket.off('data', read);
            socket.destroy();
            return;
          }
          chunks.push(rest);
        }
        return;
      }

      const part = chunk.subarray(offset, end);
      const lineBytes = pendingBytes + part.length;
      if (lineBytes > maxBytes) {
        socket.off('data', read);
        socket.destroy();
        return;
      }

      const line = chunks.length === 0 ? part.toString('utf8') : Buffer.concat([...chunks, part], lineBytes).toString('utf8');
      chunks = [];
      pendingBytes = 0;
      offset = end + 1;

      if (receive(line)) {
        continue;
      }

      socket.off('data', read);
      return;
    }
  };

  socket.on('data', read);
}
