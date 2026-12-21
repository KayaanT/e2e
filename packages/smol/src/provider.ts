import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import path from 'node:path';
import type { BrowserLease, BrowserProvider, BrowserProviderScope, BrowserReleaseContext, BrowserRequest } from '@e2e-dev/web';
import { ConfigurationError } from 'e2e/engine';
import { smolMachines, type SmolMachine, type SmolMachines } from './machines.ts';

const IMAGE = 'mcr.microsoft.com/playwright:v1.66.0-noble';
const GUEST_PORT = 80;
const CHROMIUM_CDP_PORT = 9229;

const DOWNLOADS_DIR = '/tmp/e2e-downloads';

const DEFAULT_CPUS = 2;
const DEFAULT_MEMORY_MB = 2048;

const CDP_READY_MS = 60_000;

const SWEEP_ATTEMPTS = 5;
const SWEEP_RETRY_MS = 2_000;

const APP_SOURCE_MOUNT = '/e2e-source';
const APP_DIR = '/app';
const APP_LOG = '/tmp/e2e-app.log';
const APP_READY_SECONDS = 180;

/**
 * An app that runs inside each browser machine, beside the browser, instead
 * of on this computer. In `attempt` scope every attempt's branch then holds
 * its own copy of the running app and everything it wrote to disk, a
 * database included.
 */
export interface SmolApp {
  /**
   * Directory on this computer copied into the machine at `/app`, resolved
   * against the directory the run starts in; `.` by default. `node_modules`,
   * `.git`, and `.e2e` are left out, so dependencies install for the
   * machine's Linux in `setup`.
   */
  readonly source?: string | undefined;
  /**
   * Shell script run as root in `/app` once per browser machine, before
   * `start`: install a runtime and dependencies, create and seed a
   * database. The image already includes Node.js and npm (`npm ci` is enough).
   */
  readonly setup?: string | undefined;
  /** Shell command that serves the app, run in `/app` in the background: `node server.mjs`, `npm start`. */
  readonly start: string;
  /** Port the app listens on inside the machine; the browser opens it as `http://localhost:<port>`. */
  readonly port: number;
  /** Environment for `setup` and `start`. */
  readonly env?: Readonly<Record<string, string>> | undefined;
}

export interface SmolOptions {
  /**
   * `attempt` (default): every test attempt gets its own branch of a warm
   * browser machine, a copy-on-write clone of the running Chromium typically
   * ready in about a second, depending on port readiness, and deleted when
   * the attempt ends. `worker`: one browser machine per worker slot for the
   * run, no branching.
   */
  readonly scope?: BrowserProviderScope | undefined;
  /**
   * Shell script run as root once per browser machine, before Chromium
   * starts, in the Ubuntu Playwright image: `apt-get update && apt-get
   * install -y fonts-noto-cjk` for more fonts, a CA certificate, a hosts entry.
   */
  readonly setup?: string | undefined;
  /** vCPUs per browser machine, 2 by default. */
  readonly cpus?: number | undefined;
  /** Memory per browser machine in MiB, 2048 by default. Unused memory goes back to the host. */
  readonly memoryMb?: number | undefined;
  /**
   * Ports on this computer's loopback the browser reaches as its own
   * `localhost`, so an app the run serves at `http://localhost:3000` opens
   * unchanged inside the machine. This is not a network allowlist: the
   * machine can also reach host loopback through `host.smolvm.internal`.
   */
  readonly hostPorts?: readonly number[] | undefined;
  /**
   * Drives the warm browser once before any attempt branches it: sign in,
   * seed storage, open the app. Every attempt then starts from that state.
   * It gets the browser's DevTools endpoint and must disconnect, not close
   * the browser, before it resolves. Runs once per worker slot. `attempt`
   * scope only: in `worker` scope every attempt gets a new browser context,
   * which would never see it.
   */
  readonly prepare?: ((cdpEndpoint: string) => Promise<void>) | undefined;
  /**
   * Runs the app under test inside each browser machine instead of on this
   * computer: its code never runs on the host, and every attempt gets its
   * own copy of the running app and its data. Point the target's `app.url`
   * at `http://localhost:<port>` and declare no `app.command`.
   */
  readonly app?: SmolApp | undefined;
}

interface Browser {
  readonly machine: SmolMachine;
  readonly endpoint: string;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 8);
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('no free port'))));
    });
  });
}

async function waitForCdp(endpoint: string, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + CDP_READY_MS;
  let last = 'no answer';
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]) });
      if (response.ok) return;
      last = `HTTP ${response.status}`;
    } catch (cause) {
      signal.throwIfAborted();
      last = cause instanceof Error ? cause.message : String(cause);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`browser at ${endpoint} did not answer within ${CDP_READY_MS / 1000}s (${last})`);
}

function detached(command: string, log = '/dev/null'): string {
  return `nohup setsid ${command} </dev/null >${log} 2>&1 &`;
}

const TCP_RELAY = `const net = require('node:net');
const [listen, host, port, bind] = process.argv.slice(1);
net.createServer((client) => {
  const peer = net.connect(Number(port), host);
  client.setNoDelay(true);
  peer.setNoDelay(true);
  client.on('error', () => peer.destroy());
  peer.on('error', () => client.destroy());
  client.on('close', () => peer.destroy());
  peer.on('close', () => client.destroy());
  client.pipe(peer);
  peer.pipe(client);
}).listen(Number(listen), bind);`;

function tcpRelay(listen: number, host: string, port: number, bind: string, log = '/dev/null'): string {
  return detached(`node -e ${shellQuote(TCP_RELAY)} ${listen} ${shellQuote(host)} ${port} ${shellQuote(bind)}`, log);
}

function startScript(setup: string | undefined, hostPorts: readonly number[]): string {
  return [
    'set -e',
    ...(setup === undefined ? [] : [setup]),
    `mkdir -p ${DOWNLOADS_DIR}`,
    'chrome=$(find /ms-playwright -maxdepth 3 -type f -name chrome | head -n 1)',
    '[ -x "$chrome" ] || { echo "Playwright Chromium is missing from the browser image" >&2; exit 1; }',
    ...hostPorts.map((port) => tcpRelay(port, 'host.smolvm.internal', port, '127.0.0.1')),
    tcpRelay(GUEST_PORT, '127.0.0.1', CHROMIUM_CDP_PORT, '0.0.0.0', '/tmp/e2e-cdp-relay.log'),
    detached(
      `"$chrome" --headless=new --no-sandbox --disable-gpu --disable-dev-shm-usage --no-first-run --no-default-browser-check --disable-features=BackForwardCache --remote-debugging-port=${CHROMIUM_CDP_PORT} --user-data-dir=/tmp/e2e-chromium about:blank`,
      '/tmp/e2e-chromium.log',
    ),
    `ready=; for i in $(seq 300); do if curl -fsS --max-time 1 http://127.0.0.1:${GUEST_PORT}/json/version >/dev/null 2>&1; then ready=1; break; fi; sleep 0.1; done`,
    '[ -n "$ready" ] || { echo "chromium did not start:" >&2; tail -5 /tmp/e2e-chromium.log >&2; tail -5 /tmp/e2e-cdp-relay.log >&2; exit 1; }',
  ].join('\n');
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function checkPort(what: string, port: unknown): void {
  const valid = typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65_535;
  if (!valid || port === GUEST_PORT || port === CHROMIUM_CDP_PORT) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `smol: ${what} must be a port from 1 to 65535 other than ${GUEST_PORT} and ${CHROMIUM_CDP_PORT}, which the browser uses; got ${JSON.stringify(port)}`,
    );
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

function appScript(app: SmolApp): string {
  const exports = Object.entries(app.env ?? {}).map(([name, value]) => `export ${name}=${shellQuote(value)}`);
  return [
    'set -e',
    ...exports,
    `mkdir -p ${APP_DIR}`,
    `tar -C ${APP_SOURCE_MOUNT} --exclude=./node_modules --exclude=./.git --exclude=./.e2e -cf - . | tar -C ${APP_DIR} -xf -`,
    `cd ${APP_DIR}`,
    ...(app.setup === undefined ? [] : [app.setup]),
    detached(`sh -c ${shellQuote(app.start)}`, APP_LOG),
    `ready=; for i in $(seq ${APP_READY_SECONDS * 4}); do code=$(curl -s -o /dev/null --max-time 1 -w '%{http_code}' http://127.0.0.1:${app.port}/) || true; if [ -n "$code" ] && [ "$code" != 000 ]; then ready=1; break; fi; sleep 0.25; done`,
    `[ -n "$ready" ] || { echo "the app did not answer on port ${app.port} within ${APP_READY_SECONDS}s:" >&2; tail -20 ${APP_LOG} >&2; exit 1; }`,
  ].join('\n');
}

/**
 * Chromium in smol machines for `web({ browser: smol() })`. Each worker slot
 * boots one browser machine on this computer's smol engine and, with
 * `prepare`, drives it into the state tests start from. In `attempt` scope
 * (the default) every attempt then gets a live copy-on-write branch of that
 * running browser, cookies, storage, and open pages included, and the branch
 * is deleted when the attempt ends. Machines are labeled with the run and
 * target, and named after both, so `sweep` deletes what a dead worker left.
 */
export function smol(options: SmolOptions = {}): BrowserProvider {
  const { scope = 'attempt', setup, cpus = DEFAULT_CPUS, memoryMb = DEFAULT_MEMORY_MB, hostPorts = [], prepare, app } = options;
  for (const port of hostPorts) checkPort(`hostPorts entry`, port);
  if (app !== undefined) {
    checkPort('app.port', app.port);
    for (const name of Object.keys(app.env ?? {})) {
      if (!ENV_NAME.test(name)) {
        throw new ConfigurationError('INVALID_CONFIG', `smol: app.env name ${JSON.stringify(name)} is not a shell variable name (letters, digits, and _, not starting with a digit)`);
      }
    }
    if (hostPorts.includes(app.port)) {
      throw new ConfigurationError('INVALID_CONFIG', `smol: port ${app.port} is both app.port and in hostPorts; the browser's localhost:${app.port} can be only one of them`);
    }
  }
  const appSource = app === undefined ? undefined : path.resolve(app.source ?? '.');
  if (prepare !== undefined && scope === 'worker') {
    throw new ConfigurationError('INVALID_CONFIG', 'smol: prepare needs scope "attempt"; with scope "worker" every attempt gets a new browser context, so use sessions there');
  }
  const machines: SmolMachines = smolMachines();
  const prefixFor = (runId: string, targetName: string) => `e2e-${digest(`${runId}\n${targetName}`)}`;

  const boot = async (request: BrowserRequest, name: string): Promise<Browser> => {
    request.signal.throwIfAborted();
    const hostPort = await freePort();
    request.signal.throwIfAborted();
    const machine = await machines.create({
      name,
      image: IMAGE,
      cpus,
      memoryMb,
      port: { host: hostPort, guest: GUEST_PORT },
      labels: { e2e_run: request.runId, e2e_target: request.targetName },
      persistent: scope === 'worker',
      ...(appSource === undefined ? {} : { mount: { source: appSource, target: APP_SOURCE_MOUNT } }),
    });
    const endpoint = `http://127.0.0.1:${hostPort}`;
    try {
      request.signal.throwIfAborted();
      await machine.shell(startScript(setup, hostPorts), request.signal);
      if (app !== undefined) await machine.shell(appScript(app), request.signal);
      await waitForCdp(endpoint, request.signal);
      if (prepare !== undefined) await prepare(endpoint);
      request.signal.throwIfAborted();
      return { machine, endpoint };
    } catch (cause) {
      const failure: unknown = request.signal.aborted ? request.signal.reason : cause;
      await machines.delete(name).catch(() => false);
      throw failure;
    }
  };

  const warm = new Map<string, { readonly browser: Promise<Browser>; readonly signal: AbortSignal }>();
  const warmFor = async (request: BrowserRequest): Promise<Browser> => {
    const slot = `${prefixFor(request.runId, request.targetName)}-w${request.slot}`;
    let booting = warm.get(slot);
    if (booting === undefined) {
      const browser = boot(request, `${slot}-${randomBytes(6).toString('hex')}`);
      const started = { browser, signal: request.signal };
      booting = started;
      warm.set(slot, started);
      const discard = () => { if (warm.get(slot) === started) warm.delete(slot); };
      request.signal.addEventListener('abort', discard, { once: true });
      if (request.signal.aborted) discard();
      void browser.then(
        () => request.signal.removeEventListener('abort', discard),
        () => { request.signal.removeEventListener('abort', discard); discard(); },
      );
    }
    try {
      return await booting.browser;
    } catch (cause) {
      if (booting.signal.aborted && cause === booting.signal.reason && !request.signal.aborted) return warmFor(request);
      throw cause;
    }
  };

  return {
    name: 'smol',
    scope,
    async acquire(request: BrowserRequest): Promise<BrowserLease> {
      if (scope === 'worker') {
        const name = `${prefixFor(request.runId, request.targetName)}-s${request.slot}-${randomBytes(3).toString('hex')}`;
        const { endpoint } = await boot(request, name);
        request.log(`browser machine ${name}`);
        return { id: name, cdpEndpoint: endpoint };
      }
      const { attemptId } = request;
      if (attemptId === undefined) throw new Error('smol attempt scope requires an attemptId');

      const source = await warmFor(request);
      const name = `${source.machine.name}-${digest(attemptId)}`;
      const hostPort = await freePort();
      const started = Date.now();
      const endpoint = `http://127.0.0.1:${hostPort}`;
      try {
        await source.machine.branch(name, { host: hostPort, guest: GUEST_PORT });
        await waitForCdp(endpoint, request.signal);
      } catch (cause) {
        await machines.delete(name).catch(() => false);
        throw cause;
      }
      request.log(`browser ${name}, branched from ${source.machine.name} in ${Date.now() - started} ms`);
      return { id: name, cdpEndpoint: endpoint };
    },
    async release(lease: BrowserLease): Promise<void> {
      await machines.delete(lease.id);
    },
    async sweep(context: BrowserReleaseContext): Promise<readonly string[]> {
      const prefix = prefixFor(context.runId, context.targetName);
      const open = (await machines.list()).filter((name) => name.startsWith(`${prefix}-`)).toSorted((a, b) => b.length - a.length);
      const deleted: string[] = [];
      const failed: string[] = [];
      for (const name of open) {
        for (let attempt = 1; ; attempt += 1) {
          try {
            if (await machines.delete(name)) deleted.push(name);
            break;
          } catch (cause) {
            if (attempt < SWEEP_ATTEMPTS && !context.signal.aborted) {
              await new Promise((resolve) => setTimeout(resolve, SWEEP_RETRY_MS));
              continue;
            }
            failed.push(`${name} (${cause instanceof Error ? cause.message : String(cause)})`);
            break;
          }
        }
      }
      if (failed.length > 0) throw new Error(`deleted ${deleted.length === 0 ? 'none' : deleted.join(', ')}; could not delete ${failed.join(', ')}`);
      return deleted;
    },
    downloads: {
      dir: DOWNLOADS_DIR,
      read: async (lease, file) => machines.readFile(lease.id, file),
    },
  };
}
