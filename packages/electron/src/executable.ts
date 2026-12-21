import { spawn } from 'node:child_process';
import { accessSync, closeSync, constants, existsSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigurationError, InfrastructureError } from '@e2e-dev/core/engine';
import { INCOMPLETE_INSTALL } from './install-lock.ts';

const INSTALL_OUTPUT_TAIL = 2000;

interface ElectronPackage {
  readonly directory: string;
  readonly binary: string | undefined;
  readonly version: string;
  readonly override?: string;
}

type RunEnv = Readonly<Record<string, string | undefined>>;

function namedBinary(directory: string): string {
  try {
    return readFileSync(path.join(directory, 'path.txt'), 'utf8').trim();
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw cause;
  }
}

function platformBinary(platform: NodeJS.Platform): string {
  if (platform === 'darwin') return path.join('Electron.app', 'Contents', 'MacOS', 'Electron');
  return platform === 'win32' ? 'electron.exe' : 'electron';
}

function usesIncompleteDistribution(directory: string, override: string, binary: string | undefined): boolean {
  if (!existsSync(path.join(directory, INCOMPLETE_INSTALL))) return false;
  const dist = path.join(directory, 'dist');
  if (path.resolve(override) === dist) return true;
  try {
    const written = realpathSync(dist);
    return realpathSync(override) === written || (binary !== undefined && realpathSync(binary).startsWith(written + path.sep));
  } catch {
    return false;
  }
}

function electronPackage(projectRoot: string, env: RunEnv, platform: NodeJS.Platform): ElectronPackage | undefined {
  let manifest: string;
  try {
    manifest = createRequire(path.join(projectRoot, 'package.json')).resolve('electron/package.json');
  } catch {
    return undefined;
  }
  const directory = path.dirname(manifest);
  const parsed: unknown = JSON.parse(readFileSync(manifest, 'utf8'));
  const version = typeof parsed === 'object' && parsed !== null && 'version' in parsed && typeof parsed.version === 'string' ? parsed.version : 'unknown';
  const relative = namedBinary(directory);
  const override = env['ELECTRON_OVERRIDE_DIST_PATH'];
  if (override) {
    const names = relative === '' ? ['electron', platformBinary(platform)] : [relative];
    const binary = names.map((name) => path.join(override, name)).find((file) => existsSync(file));
    if (!usesIncompleteDistribution(directory, override, binary)) return { directory, binary, version, override: binary ?? path.join(override, relative || 'electron') };
  }
  const binary = relative === '' ? undefined : path.join(directory, 'dist', relative);
  const ready = binary !== undefined && existsSync(binary) && namedBinary(directory) === relative;
  return { directory, binary: ready ? binary : undefined, version };
}

function isExecutableFile(file: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (platform !== 'win32') {
      accessSync(file, constants.X_OK);
      return true;
    }
    const signature = Buffer.alloc(2);
    const handle = openSync(file, 'r');
    try {
      return readSync(handle, signature, 0, 2, 0) === 2 && signature.toString('latin1') === 'MZ';
    } finally {
      closeSync(handle);
    }
  } catch {
    return false;
  }
}

function isDirectory(file: string): boolean {
  try {
    return statSync(file).isDirectory();
  } catch {
    return false;
  }
}

function entries(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
}

const NAMED_EXECUTABLES = 5;

function squirrelApp(file: string): string | undefined {
  const directory = path.dirname(file);
  const name = path.basename(file);
  const siblings = entries(directory);
  if (!siblings.some((sibling) => sibling.toLowerCase() === 'update.exe')) return undefined;
  const versions = siblings.filter((sibling) => /^app-\d/.test(sibling) && existsSync(path.join(directory, sibling, name))).toSorted();
  const [only] = versions;
  if (only === undefined) return undefined;
  return versions.length === 1 ? path.join(directory, only, name) : `${name} in one of the version folders beside it (${versions.join(', ')})`;
}

function executableHint(resolved: string, platform: NodeJS.Platform): string {
  if (/\.app[\\/]?$/.test(resolved)) return `; a macOS app runs as the binary inside its bundle, ${path.join(resolved, 'Contents', 'MacOS', path.basename(resolved, '.app'))}`;
  if (platform !== 'win32') return '';
  if (/\.lnk$/i.test(resolved)) return '; it is a shortcut: name the .exe it points to (its Target, under Properties)';
  if (isExecutableFile(`${resolved}.exe`, platform)) return `; name the file with its extension, ${squirrelApp(`${resolved}.exe`) ?? `${resolved}.exe`}`;
  if (!isDirectory(resolved)) return '';
  const programs = entries(resolved)
    .filter((name) => /\.exe$/i.test(name))
    .toSorted();
  if (programs.length === 0) return '; name the app\'s .exe, not a folder';
  const installed = programs.map((name) => squirrelApp(path.join(resolved, name))).find((app) => app !== undefined);
  if (installed !== undefined) return `; name the app's .exe, ${installed}`;
  return `; name the app's .exe inside the folder (it holds ${programs.slice(0, NAMED_EXECUTABLES).join(', ')}${programs.length > NAMED_EXECUTABLES ? ', and more' : ''})`;
}

type Executable =
  | { readonly kind: 'named'; readonly file: string }
  | { readonly kind: 'installed'; readonly file: string; readonly version: string }
  | { readonly kind: 'undownloaded'; readonly package: ElectronPackage }
  | { readonly kind: 'misconfigured'; readonly problem: string };

function locateExecutable(projectRoot: string, executablePath: string | undefined, env: RunEnv, platform: NodeJS.Platform): Executable {
  if (executablePath !== undefined) {
    const resolved = path.resolve(projectRoot, executablePath);
    if (!isExecutableFile(resolved, platform)) {
      return { kind: 'misconfigured', problem: `electron({ executablePath }) names ${resolved}, which is not an executable file${executableHint(resolved, platform)}` };
    }
    const launched = platform === 'win32' ? squirrelApp(resolved) : undefined;
    if (launched !== undefined) {
      return { kind: 'misconfigured', problem: `electron({ executablePath }) names ${resolved}, the launcher its installer left there: it starts the app and exits, so name the app itself, ${launched}` };
    }
    return { kind: 'named', file: resolved };
  }
  const installed = electronPackage(projectRoot, env, platform);
  if (installed === undefined) {
    return {
      kind: 'misconfigured',
      problem: `electron() starts the electron package installed in the project, and ${projectRoot} has none: install it (npm install --save-dev electron), or name an executable with electron({ executablePath })`,
    };
  }
  if (installed.binary !== undefined) return { kind: 'installed', file: installed.binary, version: installed.version };
  if (installed.override !== undefined) {
    return { kind: 'misconfigured', problem: `ELECTRON_OVERRIDE_DIST_PATH names the directory of the Electron binary, and none is at ${installed.override}; fix the variable or unset it` };
  }
  return { kind: 'undownloaded', package: installed };
}

export function resolveExecutable(projectRoot: string, executablePath: string | undefined, env: RunEnv, platform: NodeJS.Platform = process.platform): string {
  const found = locateExecutable(projectRoot, executablePath, env, platform);
  switch (found.kind) {
    case 'named':
    case 'installed':
      return found.file;
    case 'misconfigured':
      throw new ConfigurationError('INVALID_CONFIG', found.problem);
    case 'undownloaded':
      throw new InfrastructureError(
        'ELECTRON_INSTALL_FAILED',
        `electron ${found.package.version} is installed at ${found.package.directory} without its binary; the engine's prepare step downloads it before the first test`,
      );
  }
}

export function installedVersion(projectRoot: string, executablePath: string | undefined, env: RunEnv, platform: NodeJS.Platform = process.platform): string | undefined {
  const found = locateExecutable(projectRoot, executablePath, env, platform);
  return found.kind === 'installed' ? found.version : undefined;
}

export async function ensureElectronBinary(projectRoot: string, executablePath: string | undefined, env: RunEnv, log: (line: string) => void, signal: AbortSignal): Promise<void> {
  const found = locateExecutable(projectRoot, executablePath, env, process.platform);
  if (found.kind === 'misconfigured') throw new ConfigurationError('INVALID_CONFIG', found.problem);
  if (found.kind !== 'undownloaded') return;
  await download(found.package, env, log, signal);
  if (electronPackage(projectRoot, env, process.platform)?.binary === undefined) {
    throw new InfrastructureError('ELECTRON_INSTALL_FAILED', `electron ${found.package.version}'s install.js finished, but its binary is still missing at ${found.package.directory}`);
  }
}

function installProcess(): string {
  const built = fileURLToPath(new URL('./install-process.js', import.meta.url));
  return existsSync(built) ? built : fileURLToPath(new URL('./install-process.ts', import.meta.url));
}

async function download(installed: ElectronPackage, env: RunEnv, log: (line: string) => void, signal: AbortSignal): Promise<void> {
  const script = path.join(installed.directory, 'install.js');
  if (!existsSync(script)) {
    throw new InfrastructureError('ELECTRON_INSTALL_FAILED', `electron ${installed.version} at ${installed.directory} has no binary and no install.js to download it with; reinstall the electron package`);
  }
  log(`downloading the Electron ${installed.version} binary`);
  const failure = await new Promise<string | undefined>((resolve) => {
    const child = spawn(process.execPath, [installProcess(), script], { cwd: installed.directory, env: { ...env, ELECTRON_OVERRIDE_DIST_PATH: undefined }, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let tail = '';
    const read = (chunk: Buffer): void => {
      const text = chunk.toString('utf8');
      tail = (tail + text).slice(-INSTALL_OUTPUT_TAIL);
      for (const line of text.split(/\r?\n/)) if (line.trim() !== '') log(line.trim());
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', (cause) => resolve(cause.message));
    child.on('close', (code, killSignal) => resolve(code === 0 ? undefined : `install.js ${killSignal === null ? `exited with ${String(code)}` : `was killed (${killSignal})`}${tail.trim() === '' ? '' : `: ${tail.trim()}`}`));
  });
  if (failure !== undefined) throw new InfrastructureError('ELECTRON_INSTALL_FAILED', `downloading the Electron ${installed.version} binary failed: ${failure}`);
}

export function describeExecutable(projectRoot: string, executablePath: string | undefined, env: RunEnv, platform: NodeJS.Platform = process.platform): { readonly status: 'pass' | 'warn' | 'fail'; readonly message: string } {
  const found = locateExecutable(projectRoot, executablePath, env, platform);
  switch (found.kind) {
    case 'named':
      return { status: 'pass', message: `starts ${found.file}` };
    case 'installed':
      return { status: 'pass', message: `electron ${found.version} at ${found.file}` };
    case 'undownloaded':
      return { status: 'warn', message: `electron ${found.package.version} is installed without its binary; the first run downloads it` };
    case 'misconfigured':
      return { status: 'fail', message: found.problem };
  }
}

export function appPathProblem(projectRoot: string, appPath: string): string | undefined {
  const resolved = path.resolve(projectRoot, appPath);
  if (!existsSync(resolved)) return `app.appPath names ${resolved}, which does not exist`;
  if (statSync(resolved).isFile()) return undefined;
  const manifest = path.join(resolved, 'package.json');
  let main = 'index.js';
  if (existsSync(manifest)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/, ''));
      const entry = typeof parsed === 'object' && parsed !== null && 'main' in parsed ? parsed.main : undefined;
      if (typeof entry === 'string' && entry !== '') main = entry;
    } catch {
      return `app.appPath names ${resolved}, whose package.json is not valid JSON`;
    }
  }
  const script = path.resolve(resolved, main);
  if (!existsSync(script) && !existsSync(`${script}.js`)) return `app.appPath names ${resolved}, and its main script ${script} does not exist; set "main" in its package.json`;
  return undefined;
}
