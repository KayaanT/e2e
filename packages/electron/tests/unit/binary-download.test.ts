import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { describeExecutable, ensureElectronBinary, resolveExecutable } from '../../src/executable.ts';

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, existsSync: vi.fn(fs.existsSync) };
});
const realFs = await vi.importActual<typeof import('node:fs')>('node:fs');

const root = mkdtempSync(path.join(tmpdir(), 'e2e-electron-download-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeEach(() => vi.stubEnv('ELECTRON_OVERRIDE_DIST_PATH', undefined));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(existsSync).mockReset();
});

const INSTALL_JS = `
const fs = require('node:fs');
const path = require('node:path');
const log = (line) => fs.appendFileSync(path.join(__dirname, 'install.log'), line + '\\n');
const marker = path.join(__dirname, 'extracting');
const binary = path.join(__dirname, 'dist', 'electron');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
if (fs.existsSync(path.join(__dirname, 'path.txt')) && fs.existsSync(binary)) process.exit(0);
if (fs.existsSync(marker) && alive(Number(fs.readFileSync(marker, 'utf8')))) log('overlap');
fs.writeFileSync(marker, String(process.pid));
if (process.env.ELECTRON_OVERRIDE_DIST_PATH) log('override');
log('extract');
fs.mkdirSync(path.dirname(binary), { recursive: true });
fs.writeFileSync(binary, '');
const started = Date.now();
const waiting = setInterval(() => {
  if (Date.now() - started > 45000) process.exit(1);
  if (!fs.existsSync(path.join(__dirname, 'finish'))) return;
  clearInterval(waiting);
  fs.writeFileSync(path.join(__dirname, 'dist', 'framework'), '');
  fs.rmSync(marker, { force: true });
  fs.writeFileSync(path.join(__dirname, 'path.txt'), 'electron');
}, 10);
`;

interface Fixture {
  readonly electron: string;
  readonly projects: readonly [string, string];
  readonly installs: () => string[];
  readonly writer: () => number;
  readonly binary: () => boolean;
  readonly framework: () => boolean;
  readonly finish: () => void;
  readonly locked: () => boolean;
}

function fixture(name: string): Fixture {
  const electron = path.join(root, name, 'store', 'electron');
  mkdirSync(electron, { recursive: true });
  writeFileSync(path.join(electron, 'package.json'), JSON.stringify({ name: 'electron', version: '45.5.0', main: 'index.js' }));
  writeFileSync(path.join(electron, 'index.js'), '');
  writeFileSync(path.join(electron, 'install.js'), INSTALL_JS);
  const projects = (['checkout', 'scratch'] as const).map((project) => {
    const directory = path.join(root, name, project);
    mkdirSync(path.join(directory, 'node_modules'), { recursive: true });
    writeFileSync(path.join(directory, 'package.json'), '{}');
    symlinkSync(electron, path.join(directory, 'node_modules', 'electron'), 'junction');
    return directory;
  }) as [string, string];
  const log = path.join(electron, 'install.log');
  const marker = path.join(electron, 'extracting');
  return {
    electron,
    projects,
    installs: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
    writer: () => (existsSync(marker) ? Number(readFileSync(marker, 'utf8')) : 0),
    binary: () => existsSync(path.join(electron, 'dist', 'electron')),
    framework: () => existsSync(path.join(electron, 'dist', 'framework')),
    finish: () => writeFileSync(path.join(electron, 'finish'), ''),
    locked: () => existsSync(path.join(electron, '.e2e-install.lock')),
  };
}

const helper = fileURLToPath(new URL('./helpers/prepare-run.ts', import.meta.url));

const WAITS = 'waiting for another run that is downloading the Electron binary';

const PREPARE_MS = 20_000;

interface PrepareRun {
  readonly child: ChildProcess;
  readonly waits: () => boolean;
  readonly exited: () => Promise<'prepared' | 'still running' | Error>;
}

function prepareRun(project: string): PrepareRun {
  const child = spawn(process.execPath, [helper, project], { stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => void child.kill('SIGKILL'));
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
  const closed = new Promise<'prepared' | Error>((resolve) => child.on('close', (code) => resolve(code === 0 ? 'prepared' : new Error(output))));
  return { child, waits: () => output.includes(WAITS), exited: () => Promise.race([closed, sleep(PREPARE_MS).then(() => 'still running' as const)]) };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function eventually(condition: () => boolean): Promise<boolean> {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline && !condition(); ) await sleep(10);
  return condition();
}

describe('downloading the Electron binary', { timeout: 60_000 }, () => {
  it('writes it once when two runs that share the electron package start together', async () => {
    const { projects, installs, writer, finish, locked } = fixture('together');
    const runs = projects.map((project) => prepareRun(project));
    expect(await eventually(() => writer() > 0)).toBe(true);
    expect(await eventually(() => runs.some((run) => run.waits()))).toBe(true);
    finish();
    expect(await Promise.all(runs.map((run) => run.exited()))).toEqual(['prepared', 'prepared']);
    expect(installs()).toEqual(['extract']);
    expect(locked()).toBe(false);
    for (const project of projects) expect(resolveExecutable(project, undefined, {})).toMatch(/electron$/);
  });

  it.skipIf(process.platform === 'win32')('waits for a download whose run was killed, since its install.js is still writing', async () => {
    const { projects, installs, writer, finish } = fixture('killed-run');
    const first = prepareRun(projects[0]);
    expect(await eventually(() => writer() > 0)).toBe(true);
    first.child.kill('SIGKILL');
    expect(await first.exited()).toBeInstanceOf(Error);
    const second = prepareRun(projects[1]);
    expect(await eventually(second.waits)).toBe(true);
    finish();
    expect(await second.exited()).toBe('prepared');
    expect(installs()).toEqual(['extract']);
  });

  it('as a guard for the lock: downloads again after a download that was killed half way', async () => {
    const { projects, installs, writer, binary, framework, finish, locked } = fixture('killed-download');
    const first = prepareRun(projects[0]);
    expect(await eventually(binary)).toBe(true);
    expect(framework()).toBe(false);
    process.kill(writer(), 'SIGKILL');
    expect(await first.exited()).toBeInstanceOf(Error);
    finish();
    expect(await prepareRun(projects[1]).exited()).toBe('prepared');
    expect(installs()).toEqual(['extract', 'extract']);
    expect(locked()).toBe(false);
  });

  it('waits for the framework when a path.txt left behind names a binary that is half written', async () => {
    const { electron, projects, installs, binary, framework, finish } = fixture('left-path');
    writeFileSync(path.join(electron, 'path.txt'), 'electron');
    const first = prepareRun(projects[0]);
    expect(await eventually(binary)).toBe(true);
    const lines: string[] = [];
    const second = ensureElectronBinary(projects[1], undefined, process.env, (line) => lines.push(line), new AbortController().signal).then(framework);
    const waited = eventually(() => lines.includes(WAITS)).then((seen) => (seen ? 'waited' : 'never waited'));
    expect(await Promise.race([second, waited])).toBe('waited');
    finish();
    expect(await second).toBe(true);
    expect(await first.exited()).toBe('prepared');
    expect(installs()).toEqual(['extract']);
  });

  it('calls a binary not ready when a download began between the read of path.txt and the look for the binary', () => {
    const { electron, projects } = fixture('late-reader');
    const pathFile = path.join(electron, 'path.txt');
    writeFileSync(pathFile, 'electron');
    const binary = path.join(realpathSync(electron), 'dist', 'electron');
    vi.mocked(existsSync).mockImplementation((target) => {
      if (target === binary && realFs.existsSync(pathFile)) {
        realFs.rmSync(pathFile);
        realFs.mkdirSync(path.dirname(binary));
        realFs.writeFileSync(binary, '');
      }
      return realFs.existsSync(target);
    });
    expect(describeExecutable(projects[0], undefined, {}).status).toBe('warn');
    expect(realFs.existsSync(binary)).toBe(true);
  });

  it('as a guard for an override: keeps the binary ELECTRON_OVERRIDE_DIST_PATH names ready while a download removes path.txt', () => {
    const { electron, projects } = fixture('late-override');
    const pathFile = path.join(electron, 'path.txt');
    writeFileSync(pathFile, 'electron');
    const override = path.join(root, 'late-override', 'custom-dist');
    mkdirSync(override);
    writeFileSync(path.join(override, 'electron'), '');
    vi.mocked(existsSync).mockImplementation((target) => {
      if (target === path.join(override, 'electron')) realFs.rmSync(pathFile, { force: true });
      return realFs.existsSync(target);
    });
    expect(describeExecutable(projects[0], undefined, { ELECTRON_OVERRIDE_DIST_PATH: override }).status).toBe('pass');
    expect(realFs.existsSync(pathFile)).toBe(false);
  });

  it('waits when an override links to the distribution the other run is still writing', async () => {
    const { electron, projects, binary, framework, finish, installs } = fixture('shared-override');
    const first = prepareRun(projects[0]);
    expect(await eventually(binary)).toBe(true);
    const override = path.join(root, 'linked-dist');
    symlinkSync(path.join(electron, 'dist'), override, 'junction');
    const env = { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: override };
    const lines: string[] = [];
    const second = ensureElectronBinary(projects[1], undefined, env, (line) => lines.push(line), new AbortController().signal).then(framework);
    try {
      expect(await Promise.race([second, eventually(() => lines.includes(WAITS)).then((seen) => seen && 'waiting')])).toBe('waiting');
    } finally {
      finish();
      await first.exited();
    }
    expect(await second).toBe(true);
    expect(installs()).toEqual(['extract']);
    expect(existsSync(path.join(electron, '.e2e-install.incomplete'))).toBe(false);
  });

  it('calls a binary not ready when an override directory of its own links it into the distribution a download is still writing', () => {
    const { electron, projects } = fixture('linked-binary');
    const bundle = path.join(electron, 'dist', 'Electron.app');
    mkdirSync(path.join(bundle, 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(path.join(bundle, 'Contents', 'MacOS', 'Electron'), '');
    writeFileSync(path.join(electron, '.e2e-install.incomplete'), '');
    const override = path.join(root, 'linked-binary', 'override');
    mkdirSync(override);
    symlinkSync(bundle, path.join(override, 'Electron.app'), 'junction');
    expect(describeExecutable(projects[0], undefined, { ELECTRON_OVERRIDE_DIST_PATH: override }, 'darwin').status).toBe('warn');
  });

  it('as a guard for a separate override: keeps its own binary ready while the package\'s download is incomplete', () => {
    const { electron, projects } = fixture('separate-override');
    mkdirSync(path.join(electron, 'dist'));
    writeFileSync(path.join(electron, '.e2e-install.incomplete'), '');
    const override = path.join(electron, 'dist-of-its-own');
    mkdirSync(override);
    writeFileSync(path.join(override, 'electron'), '');
    expect(describeExecutable(projects[0], undefined, { ELECTRON_OVERRIDE_DIST_PATH: override }).status).toBe('pass');
  });

  it('repairs a failed extraction before an override of the package distribution can use it', async () => {
    const { electron, projects, installs, framework, finish, locked } = fixture('failed-override');
    const dist = path.join(electron, 'dist');
    const script = path.join(electron, 'install.js');
    writeFileSync(script, `
      const fs = require('node:fs');
      fs.mkdirSync('dist', { recursive: true });
      fs.writeFileSync('dist/electron', '');
      process.exit(1);
    `);
    await expect(ensureElectronBinary(projects[0], undefined, process.env, () => undefined, new AbortController().signal)).rejects.toMatchObject({ code: 'ELECTRON_INSTALL_FAILED' });
    writeFileSync(script, INSTALL_JS);
    finish();
    await ensureElectronBinary(projects[1], undefined, { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: dist }, () => undefined, new AbortController().signal);
    expect(framework()).toBe(true);
    expect(installs()).toEqual(['extract']);
    expect(locked()).toBe(false);
    expect(existsSync(path.join(electron, '.e2e-install.incomplete'))).toBe(false);
  });

  it('waits through the download before extraction creates the executable at a linked override', async () => {
    const { electron, projects, finish, framework } = fixture('early-override');
    const ready = path.join(electron, 'downloading');
    const script = `
      const fs = require('node:fs');
      fs.writeFileSync('downloading', '');
      const timer = setInterval(() => {
        if (fs.existsSync('finish')) {
          clearInterval(timer);
          require('./extract.cjs');
        }
      }, 10);
    `;
    writeFileSync(path.join(electron, 'install.js'), script);
    writeFileSync(path.join(electron, 'extract.cjs'), INSTALL_JS);
    const first = prepareRun(projects[0]);
    expect(await eventually(() => existsSync(ready))).toBe(true);
    const override = path.join(projects[1], 'node_modules', 'electron', 'dist');
    const lines: string[] = [];
    const env = { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: override };
    const second = ensureElectronBinary(projects[1], undefined, env, (line) => lines.push(line), new AbortController().signal).then(framework, (cause: unknown) => cause);
    try {
      expect(await Promise.race([second, eventually(() => lines.includes(WAITS)).then((seen) => seen && 'waiting')])).toBe('waiting');
    } finally {
      finish();
      await first.exited();
    }
    expect(await second).toBe(true);
  });

  it('as a guard for a binary supplied by hand: keeps one in the package dist usable without path.txt when no download started', async () => {
    const { electron, projects, installs } = fixture('manual-dist');
    const dist = path.join(electron, 'dist');
    mkdirSync(dist);
    writeFileSync(path.join(dist, 'electron'), '');
    const env = { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: dist };
    await ensureElectronBinary(projects[0], undefined, env, () => undefined, new AbortController().signal);
    expect(resolveExecutable(projects[0], undefined, env)).toBe(path.join(dist, 'electron'));
    expect(installs()).toEqual([]);
  });

  it('calls the package not downloaded when an override names its dist by its resolved path and an interrupted download left none', () => {
    const { electron, projects } = fixture('removed-dist');
    writeFileSync(path.join(electron, '.e2e-install.incomplete'), '');
    const env = { ELECTRON_OVERRIDE_DIST_PATH: path.join(realpathSync(electron), 'dist') };
    expect(describeExecutable(projects[0], undefined, env).status).toBe('warn');
  });

  it('as a guard for a path.txt that cannot be read: reports the error, where a missing one means not downloaded', () => {
    const { electron, projects } = fixture('unreadable-path');
    mkdirSync(path.join(electron, 'path.txt'));
    expect(() => describeExecutable(projects[0], undefined, {})).toThrow();
  });

  it('downloads again after a cancelled download, also when a path.txt left behind names its half-written binary', async () => {
    const { electron, projects, installs, binary, framework, finish } = fixture('cancelled-download');
    writeFileSync(path.join(electron, 'path.txt'), 'electron');
    const cancel = new AbortController();
    const downloading = ensureElectronBinary(projects[0], undefined, process.env, () => undefined, cancel.signal);
    expect(await eventually(binary)).toBe(true);
    cancel.abort();
    await expect(downloading).rejects.toMatchObject({ code: 'ELECTRON_INSTALL_FAILED' });
    finish();
    await ensureElectronBinary(projects[1], undefined, process.env, () => undefined, new AbortController().signal);
    expect(framework()).toBe(true);
    expect(installs()).toEqual(['extract', 'extract']);
  });

  it('as a guard for a binary in place: starts no process, also beside a lock a killed download left', async () => {
    const { electron, projects, installs } = fixture('in-place');
    mkdirSync(path.join(electron, 'dist'));
    writeFileSync(path.join(electron, 'dist', 'electron'), '');
    writeFileSync(path.join(electron, 'path.txt'), 'electron');
    writeFileSync(path.join(electron, '.e2e-install.lock'), 'elsewhere.example 1 other');
    writeFileSync(path.join(electron, 'install.js'), 'process.exit(1);');
    const lines: string[] = [];
    await ensureElectronBinary(projects[0], undefined, process.env, (line) => lines.push(line), new AbortController().signal);
    expect(lines).toEqual([]);
    expect(installs()).toEqual([]);
  });

  it('stops waiting for another run\'s download when its own run is cancelled', async () => {
    const { projects, installs, writer, finish } = fixture('cancelled');
    const first = prepareRun(projects[0]);
    expect(await eventually(() => writer() > 0)).toBe(true);
    const cancel = new AbortController();
    const lines: string[] = [];
    const outcome = ensureElectronBinary(projects[1], undefined, process.env, (line) => lines.push(line), cancel.signal).then(
      () => 'prepared',
      (cause: unknown) => cause,
    );
    expect(await eventually(() => lines.includes(WAITS))).toBe(true);
    cancel.abort();
    expect(await outcome).toMatchObject({ code: 'ELECTRON_INSTALL_FAILED' });
    finish();
    expect(await first.exited()).toBe('prepared');
    expect(installs()).toEqual(['extract']);
  });
});
