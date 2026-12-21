import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';

/** A sub-resource `lightpanda serve --load-resources` fetches; none are fetched by default. */
export type LightpandaResource = 'iframe' | 'image' | 'stylesheet';

export interface ServeOptions {
  readonly binary: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly loadResources: readonly LightpandaResource[];
  readonly args: readonly string[];
  readonly startupTimeoutMs: number;
  readonly signal: AbortSignal;
}

export interface LightpandaServer {
  readonly cdpEndpoint: string;
  readonly version: string;
  stop(graceMs: number): Promise<void>;
}

const HOST = '127.0.0.1';
const POLL_MS = 50;
const PROBE_TIMEOUT_MS = 500;
const STDERR_CAP = 64 * 1024;

export async function serve(options: ServeOptions): Promise<LightpandaServer> {
  const port = await freePort();
  const args = [
    'serve',
    '--host',
    HOST,
    '--port',
    String(port),
    ...options.loadResources.flatMap((resource) => ['--load-resources', resource]),
    ...options.args,
  ];
  const child = spawn(options.binary, args, { env: options.env, detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'pipe'] });
  const stderr = captureStderr(child);
  const exitReason = new Promise<string>((resolve) => {
    child.once('error', (cause) => resolve(`could not start ${options.binary}: ${cause.message}`));
    child.once('exit', (code, signal) => {
      const tail = stderr().trim();
      resolve(`${options.binary} exited with ${signal ?? `code ${code}`} before its CDP server answered${tail === '' ? '' : `:\n${tail}`}`);
    });
  });
  const cdpEndpoint = `ws://${HOST}:${port}/`;
  const polling = new AbortController();
  try {
    const version = await Promise.race([
      waitForVersion(`http://${HOST}:${port}/json/version`, options.startupTimeoutMs, AbortSignal.any([options.signal, polling.signal])),
      exitReason.then((reason) => {
        throw new Error(reason);
      }),
    ]);
    return { cdpEndpoint, version, stop: (graceMs) => stop(child, graceMs) };
  } catch (cause) {
    await stop(child, 1_000);
    throw cause;
  } finally {
    polling.abort();
  }
}

function captureStderr(child: ChildProcess): () => string {
  const chunks: Buffer[] = [];
  let size = 0;
  child.stderr?.on('data', (chunk: Buffer) => {
    if (size >= STDERR_CAP) return;
    chunks.push(chunk);
    size += chunk.length;
  });
  return () => Buffer.concat(chunks).toString('utf8');
}

async function waitForVersion(url: string, timeoutMs: number, signal: AbortSignal): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (signal.aborted) throw new Error('cancelled before the CDP server answered');
    if (Date.now() > deadline) throw new Error(`the CDP server did not answer on ${url} within ${timeoutMs}ms`);
    try {
      const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]) });
      if (response.ok) {
        const body: unknown = await response.json();
        const version = typeof body === 'object' && body !== null && 'Lightpanda-Version' in body ? body['Lightpanda-Version'] : undefined;
        return typeof version === 'string' ? version : 'unknown';
      }
    } catch {
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function stop(child: ChildProcess, graceMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => signalProcessGroup(child, 'SIGKILL'), graceMs);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    signalProcessGroup(child, 'SIGTERM');
  });
}

function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (pid === undefined) return;
  try {
    if (process.platform !== 'win32') process.kill(-pid, signal);
    else child.kill(signal);
  } catch {
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, HOST, () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : undefined;
      probe.close(() => (port === undefined ? reject(new Error('no free port')) : resolve(port)));
    });
  });
}
