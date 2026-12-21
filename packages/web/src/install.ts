import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { EngineError, InfrastructureError, type EngineDoctorCheck } from '@e2e-dev/core/engine';
import { browserType, type BrowserName } from './browser-connection.ts';
import { missingHostLibraries, missingLibrariesMessage, type HostLibraryProbe } from './host-libraries.ts';

const ownRequire = createRequire(import.meta.url);

function playwrightEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  return env[key] ?? env[`npm_config_${key.toLowerCase()}`] ?? env[`npm_package_config_${key.toLowerCase()}`];
}

function browserCache(env: NodeJS.ProcessEnv, packageRoot: string): string {
  const configured = playwrightEnv(env, 'PLAYWRIGHT_BROWSERS_PATH');
  if (configured === '0') return path.join(packageRoot, '.local-browsers');
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Caches') : env['XDG_CACHE_HOME'] || path.join(os.homedir(), '.cache');
  const directory = configured || path.join(base, 'ms-playwright');
  return path.isAbsolute(directory) ? directory : path.resolve(playwrightEnv(env, 'INIT_CWD') || process.cwd(), directory);
}

interface BrowserDescriptor {
  name: string;
  revision: string;
  revisionOverrides?: Record<string, string>;
}

function cachedExecutable(name: BrowserName, env: NodeJS.ProcessEnv, headed: boolean): string | undefined {
  const shell = name === 'chromium' && !headed;
  if (process.platform !== 'linux' && !(process.platform === 'darwin' && shell)) return undefined;
  if (process.arch !== 'x64' && process.arch !== 'arm64') return undefined;
  if (env['PLAYWRIGHT_HOST_PLATFORM_OVERRIDE'] || process.env['PLAYWRIGHT_HOST_PLATFORM_OVERRIDE']) return undefined;

  try {
    const entry = ownRequire.resolve('playwright-core');
    if (ownRequire.cache[entry]) return undefined;
    const root = path.dirname(entry);
    const cache = browserCache(process.env, root);
    if (env !== process.env && browserCache(env, root) !== cache) return undefined;
    const { browsers } = ownRequire(path.join(root, 'browsers.json')) as { browsers: BrowserDescriptor[] };
    const browser = browsers.find((item) => item.name === name);
    if (!browser?.revision || browser.revisionOverrides) return undefined;
    if (shell) {
      const build = browsers.find((item) => item.name === 'chromium-headless-shell');
      if (build?.revision !== browser.revision || build.revisionOverrides) return undefined;
      return headlessShellExecutable(cache, browser.revision);
    }
    const relative = {
      chromium: process.arch === 'arm64' ? 'chrome-linux-arm64/chrome' : 'chrome-linux64/chrome',
      firefox: 'firefox/firefox',
      webkit: 'pw_run.sh',
    };
    const executable = path.join(cache, `${name}-${browser.revision}`, relative[name]);
    return existsSync(executable) ? executable : undefined;
  } catch {
    return undefined;
  }
}

function headlessShellExecutable(browsersPath: string, revision: string): string | undefined {
  const shellRoot = path.join(browsersPath, `chromium_headless_shell-${revision}`);
  if (!existsSync(path.join(shellRoot, 'INSTALLATION_COMPLETE'))) return undefined;
  const executable = process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell';
  return readdirSync(shellRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(shellRoot, entry.name, executable))
    .find((candidate) => existsSync(candidate));
}

export async function installedExecutable(name: BrowserName, env: NodeJS.ProcessEnv, headed: boolean): Promise<string | false | undefined> {
  if (env['PLAYWRIGHT_BROWSERS_PATH'] !== process.env['PLAYWRIGHT_BROWSERS_PATH']) return undefined;
  const cached = cachedExecutable(name, env, headed);
  if (cached) return cached;
  try {
    const executable = (await browserType(name)).executablePath();
    if (headed || name !== 'chromium') return existsSync(executable) && executable;
    return headlessShellBeside(executable) ?? false;
  } catch {
    return false;
  }
}

async function isBrowserInstalled(name: BrowserName, env: NodeJS.ProcessEnv, headed: boolean): Promise<boolean | undefined> {
  const executable = await installedExecutable(name, env, headed);
  return executable === undefined ? undefined : executable !== false;
}

function headlessShellBeside(executable: string): string | undefined {
  const marker = `${path.sep}chromium-`;
  const at = executable.lastIndexOf(marker);
  if (at === -1) return undefined;
  const revision = executable.slice(at + marker.length).split(path.sep)[0] ?? '';
  return revision === '' ? undefined : headlessShellExecutable(executable.slice(0, at), revision);
}

export async function missingBrowserLibraries(name: BrowserName, env: NodeJS.ProcessEnv, headed: boolean, probe?: HostLibraryProbe): Promise<string[]> {
  const executable = await installedExecutable(name, env, headed);
  return typeof executable === 'string' ? missingHostLibraries(executable, env, probe) : [];
}

function playwrightCliArgs(args: readonly string[]): string[] {
  return [path.join(path.dirname(ownRequire.resolve('playwright-core/package.json')), 'cli.js'), ...args];
}

export function runPlaywrightCli(args: readonly string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, playwrightCliArgs(args), {
      stdio: 'inherit',
      env: installEnvironment(),
    });
    const forward = (signal: NodeJS.Signals) => child.kill(signal);
    process.on('SIGINT', forward);
    process.on('SIGTERM', forward);
    const settle = () => {
      process.off('SIGINT', forward);
      process.off('SIGTERM', forward);
    };
    child.on('error', (error) => {
      settle();
      reject(error);
    });
    child.on('exit', (code, signal) => {
      settle();
      resolve(code ?? (signal === null ? 1 : 128 + os.constants.signals[signal]));
    });
  });
}

export async function browserCheck(
  name: BrowserName,
  env: NodeJS.ProcessEnv,
  headed: boolean,
  isInstalled: (name: BrowserName) => boolean | undefined | Promise<boolean | undefined> = (browser) => isBrowserInstalled(browser, env, headed),
  missingLibraries: (name: BrowserName) => readonly string[] | Promise<readonly string[]> = (browser) => missingBrowserLibraries(browser, env, headed),
): Promise<EngineDoctorCheck[]> {
  const installed = await isInstalled(name);
  if (installed === undefined) return [];
  if (!installed) {
    return [
      {
        id: 'browser',
        status: 'warn',
        message: `${name} is not installed; the first run downloads it, or run "npx @e2e-dev/web install ${name}" now`,
      },
    ];
  }
  const missing = await missingLibraries(name);
  if (missing.length > 0) return [{ id: 'browser', status: 'fail', message: missingLibrariesMessage(name, missing) }];
  return [{ id: 'browser', status: 'pass', message: `${name} is installed` }];
}

export interface InstallContext {
  readonly log: (line: string) => void;
  readonly signal?: AbortSignal | undefined;
  readonly env: NodeJS.ProcessEnv;
  readonly headed: boolean;
}

export interface EnsureBrowsersOptions {
  readonly log?: (line: string) => void;
  readonly isInstalled?: (name: BrowserName) => boolean | undefined | Promise<boolean | undefined>;
  readonly install?: (names: readonly BrowserName[], context: InstallContext) => Promise<void>;
  readonly signal?: AbortSignal;
  readonly env?: NodeJS.ProcessEnv;
  readonly headed?: boolean;
}

export function installArgs(names: readonly BrowserName[], headed: boolean): string[] {
  if (headed || !names.includes('chromium')) return [...names];
  return ['--only-shell', ...names];
}

function installEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...env, PLAYWRIGHT_SKIP_BROWSER_GC: env['PLAYWRIGHT_SKIP_BROWSER_GC'] ?? '1' };
}

export async function ensureBrowsersInstalled(
  names: readonly BrowserName[],
  options: EnsureBrowsersOptions = {},
): Promise<void> {
  const env = options.env ?? process.env;
  const headed = options.headed ?? false;
  const isInstalled = options.isInstalled ?? ((name: BrowserName) => isBrowserInstalled(name, env, headed));
  const verdicts = new Map(await Promise.all([...new Set(names)].map(async (name) => [name, await isInstalled(name)] as const)));
  const missing = [...verdicts.keys()].filter((name) => verdicts.get(name) !== true);
  if (missing.length === 0) return;
  const knownMissing = missing.every((name) => verdicts.get(name) === false);
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  if (knownMissing) log(`Downloading missing Playwright browsers (first run): ${missing.join(', ')}...`);
  const install = options.install ?? runPlaywrightInstall;
  await install(missing, { log, signal: options.signal, env: installEnvironment(env), headed });
  if (knownMissing) log('Browser download complete.');
}

function forwardLines(stream: NodeJS.ReadableStream, log: (line: string) => void): void {
  let pending = '';
  const flush = (text: string) => {
    for (const line of text.split(/\r\n|\n|\r/)) {
      const trimmed = line.trimEnd();
      if (trimmed !== '') log(trimmed);
    }
  };
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    pending += chunk;
    const cut = Math.max(pending.lastIndexOf('\n'), pending.lastIndexOf('\r'));
    if (cut === -1) return;
    flush(pending.slice(0, cut + 1));
    pending = pending.slice(cut + 1);
  });
  stream.on('end', () => flush(pending));
}

function runPlaywrightInstall(
  names: readonly BrowserName[],
  { log, signal, env, headed }: InstallContext,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new EngineError('CANCELLED', 'browser install cancelled', { retryable: false }));
      return;
    }
    const child = spawn(process.execPath, playwrightCliArgs(['install', ...installArgs(names, headed)]), {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    });
    forwardLines(child.stdout, log);
    forwardLines(child.stderr, log);
    const onAbort = () => {
      child.kill();
      reject(new EngineError('CANCELLED', 'browser install cancelled', { retryable: false }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.on('exit', () => signal?.removeEventListener('abort', onAbort));
    child.on('error', (cause) => {
      reject(
        new InfrastructureError('BROWSER_INSTALL_FAILED', `failed to run playwright-core install: ${cause.message}`, {
          cause,
        }),
      );
    });
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new InfrastructureError(
          'BROWSER_INSTALL_FAILED',
          `playwright-core install ${names.join(' ')} exited with code ${String(code)}; run "npx @e2e-dev/web install ${names.join(' ')}" (pnpm: "pnpm exec e2e-web install ${names.join(' ')}") manually`,
        ),
      );
    });
  });
}
