import { execFile } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { access, lstat, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { EngineError } from '@e2e-dev/core/engine';
import { abortError, type DesktopDriver } from './driver.ts';
import type { DesktopPlatform } from './options.ts';

const execFileAsync = promisify(execFile);

export const LAUNCH_POLL_MS = 100;

export const STATE_PREFIX = 'e2e-desktop-worker-';

const SWEPT_PREFIXES = [STATE_PREFIX, 'e2e-agent-desktop-'];

export const OWNER_FILE = 'owner';

const ABANDONED = 'abandoned';

export const APP_FILE = 'app.json';

const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;

const INHERITED_ENV: Readonly<Record<DesktopPlatform, ReadonlySet<string>>> = {
  macos: new Set(['HOME', 'USER', 'LOGNAME', 'SHELL', 'PATH', 'TMPDIR', 'LANG', '__CF_USER_TEXT_ENCODING']),
  windows: new Set([
    'SYSTEMROOT',
    'WINDIR',
    'SYSTEMDRIVE',
    'COMSPEC',
    'PATH',
    'PATHEXT',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'USERNAME',
    'USERDOMAIN',
    'HOMEDRIVE',
    'HOMEPATH',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
    'ALLUSERSPROFILE',
    'PUBLIC',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'PROGRAMW6432',
    'COMMONPROGRAMFILES',
    'COMMONPROGRAMFILES(X86)',
    'COMMONPROGRAMW6432',
    'COMPUTERNAME',
    'OS',
    'PROCESSOR_ARCHITECTURE',
    'NUMBER_OF_PROCESSORS',
  ]),
};

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

export async function checkAppPath(appPath: string, bundleId: string | undefined, platform: DesktopPlatform, signal: AbortSignal): Promise<{ bundleId: string } | { problem: string }> {
  const executable = /\.exe$/i.test(appPath);
  if (platform === 'windows') {
    return executable ? checkExecutable(appPath, bundleId) : { problem: `app.appPath ${appPath} is not a Windows .exe; a .app bundle runs on macOS only` };
  }
  return executable ? { problem: `app.appPath ${appPath} is a Windows .exe; on macOS name a .app bundle` } : checkBundle(appPath, bundleId, signal);
}

async function checkExecutable(file: string, bundleId: string | undefined): Promise<{ bundleId: string } | { problem: string }> {
  const isFile = await stat(file).then((info) => info.isFile(), () => false);
  if (!isFile) return { problem: `app.appPath ${file} is not a file. Build the app first` };
  const name = path.win32.basename(file).replace(/\.exe$/i, '');
  if (bundleId !== undefined && bundleId.replace(/\.exe$/i, '').toLowerCase() !== name.toLowerCase()) {
    return { problem: `app.bundleId "${bundleId}" is not the executable "${path.win32.basename(file)}" of app.appPath; the build at appPath is what app.open() launches` };
  }
  return { bundleId: name };
}

async function checkBundle(bundle: string, bundleId: string | undefined, signal: AbortSignal): Promise<{ bundleId: string } | { problem: string }> {
  const plist = path.join(bundle, 'Contents', 'Info.plist');
  if (!existsSync(plist)) return { problem: `app.appPath ${bundle} is not an app bundle: it has no Contents/Info.plist. Build the app first` };
  const read = async (key: string): Promise<string> => {
    const { stdout } = await execFileAsync('plutil', ['-extract', key, 'raw', '-o', '-', plist], { signal }).catch(() => ({ stdout: '' }));
    return stdout.trim();
  };
  const declared = await read('CFBundleIdentifier');
  if (declared === '') return { problem: `${plist} declares no CFBundleIdentifier` };
  if (bundleId !== undefined && bundleId !== declared) {
    return { problem: `app.bundleId "${bundleId}" is not the CFBundleIdentifier "${declared}" of app.appPath ${bundle}; the build at appPath is what app.open() launches` };
  }
  const executable = (await read('CFBundleExecutable')) || path.basename(await realpath(bundle), '.app');
  const binary = path.join(bundle, 'Contents', 'MacOS', executable);
  if (!existsSync(binary)) return { problem: `app.appPath ${bundle} has no executable Contents/MacOS/${executable}. Build the app first` };
  const runnable = await stat(binary).then((info) => info.isFile(), () => false) && (await access(binary, constants.X_OK).then(() => true, () => false));
  if (!runnable) return { problem: `${binary} is not an executable file, so macOS cannot launch app.appPath ${bundle}; rebuild it, or restore its execute permission` };
  return { bundleId: declared };
}

export function inheritedEnv(env: Readonly<Record<string, string | undefined>>, platform: DesktopPlatform): Record<string, string> {
  const kept: Record<string, string> = {};
  const names = INHERITED_ENV[platform];
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (platform === 'windows' ? names.has(name.toUpperCase()) : names.has(name) || name.startsWith('LC_')) kept[name] = value;
  }
  return kept;
}

export async function sweepStateDirectories(driver: DesktopDriver): Promise<void> {
  const root = tmpdir();
  const entries = await readdir(root).catch(() => [] as string[]);
  for (const entry of entries) {
    if (!SWEPT_PREFIXES.some((prefix) => entry.startsWith(prefix))) continue;
    const directory = path.join(root, entry);
    if (!(await ownDirectory(directory))) continue;
    const ownerText = (await readFile(path.join(directory, OWNER_FILE), 'utf8').catch(() => '')).trim();
    const [ownerId = '', ownerStarted] = ownerText.split('\n');
    const owner = Number(ownerId);
    const stale =
      ownerText === ABANDONED ||
      (Number.isInteger(owner) && owner > 0 ? !ownerRuns(driver, owner, ownerStarted) : await stat(directory).then((info) => Date.now() - info.mtimeMs > ORPHAN_AGE_MS, () => false));
    if (!stale) continue;
    const parsed: unknown = await readFile(path.join(directory, APP_FILE), 'utf8').then((text): unknown => JSON.parse(text)).catch(() => undefined);
    const launched = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
    const owned: number[] = [];
    let known = true;
    if (typeof launched.token === 'string' && launched.token !== '') {
      const carriers = await driver.processesCarrying(launched.token);
      if (carriers === null) known = false;
      else owned.push(...carriers);
    }
    const { pid, started } = launched;
    if (typeof pid === 'number' && (typeof started === 'number' || typeof started === 'string') && alive(pid)) {
      const now = driver.processStarted(pid);
      const same = now === null ? undefined : sameStart(started, now);
      if (same === undefined) known = false;
      else if (same && !owned.includes(pid)) owned.push(pid);
    }
    const settled = known && (await killed(owned, Date.now() + 2_000, AbortSignal.timeout(5_000)));
    await (settled ? rm(directory, { recursive: true, force: true }) : keepOnlyRecord(directory)).catch(() => undefined);
  }
}

function ownerRuns(driver: DesktopDriver, pid: number, started: string | undefined): boolean {
  if (!alive(pid)) return false;
  if (started === undefined) return true;
  const now = driver.processStarted(pid);
  if (now === null) return true;
  return sameStart(/^\d+$/.test(started) ? Number(started) : started, now) ?? true;
}

function sameStart(recorded: number | string, now: number): boolean | undefined {
  if (typeof recorded === 'number') return recorded === now;
  const at = Date.parse(`${recorded} UTC`);
  return Number.isNaN(at) ? undefined : Math.floor(now / 1_000_000) === at / 1_000;
}

async function ownDirectory(directory: string): Promise<boolean> {
  const info = await lstat(directory).catch(() => undefined);
  if (info === undefined || !info.isDirectory()) return false;
  return process.getuid === undefined || info.uid === process.getuid();
}

export async function abandon(directory: string): Promise<void> {
  await keepOnlyRecord(directory);
  await writeFile(path.join(directory, OWNER_FILE), ABANDONED);
}

async function keepOnlyRecord(directory: string): Promise<void> {
  for (const entry of await readdir(directory).catch(() => [] as string[])) {
    if (entry !== OWNER_FILE && entry !== APP_FILE) await rm(path.join(directory, entry), { recursive: true, force: true });
  }
}

export async function killed(pids: readonly number[], until: number, signal: AbortSignal): Promise<boolean> {
  if (pids.length > 0 && signal.aborted) throw abortError(signal, 'quitting the app before it was killed');
  if (pids.length > 0 && Date.now() >= until) throw new EngineError('OPERATION_TIMEOUT', 'quitting the app ran out of time before it was killed', { retryable: false });
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
    }
  }
  while (pids.some((pid) => alive(pid))) {
    if (signal.aborted || Date.now() >= until) return false;
    await sleep(LAUNCH_POLL_MS, signal);
  }
  return true;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === 'EPERM';
  }
}
