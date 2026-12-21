import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const modules = vi.hoisted(() => new Map<string, unknown>());
const files = vi.hoisted(() => new Map<string, string>());
const resolved = vi.hoisted(() => new Map<string, string>());

vi.mock('node:fs', () => ({
  existsSync: (file: string) => files.has(file),
  readFileSync: (file: string) => {
    const text = files.get(file);
    if (text === undefined) throw new Error(`ENOENT: ${file}`);
    return text;
  },
  realpathSync: (file: string) => file,
}));

vi.mock('node:module', () => ({
  createRequire: () =>
    Object.assign(
      (specifier: string) => {
        if (!modules.has(specifier)) throw new Error(`Cannot find module '${specifier}'`);
        return modules.get(specifier);
      },
      {
        resolve: (specifier: string) => {
          const file = resolved.get(specifier);
          if (file === undefined) throw new Error(`Cannot find module '${specifier}'`);
          return file;
        },
      },
    ),
}));

const PACKAGE = '@e2e-dev/desktop-darwin-arm64';
const resolves = () => Promise.resolve({ ok: true, data: [] });
const DESKTOP = path.resolve('/repo/packages/desktop');
const CHECKOUT_BUILD = path.join(DESKTOP, 'desktop.darwin-arm64.node');

function checkout(): void {
  resolved.set(`${PACKAGE}/package.json`, path.join(DESKTOP, 'npm', 'darwin-arm64', 'package.json'));
  files.set(path.join(DESKTOP, 'package.json'), JSON.stringify({ name: '@e2e-dev/desktop' }));
  files.set(CHECKOUT_BUILD, '');
}

const complete = { status: () => ({ accessibility: true }), inputId: () => 1, cancelInput: () => undefined, menuBar: resolves, menuLevel: resolves, menuClick: resolves, press: resolves };

async function load(): Promise<unknown> {
  vi.resetModules();
  const { desktopDriver } = await import('../../src/desktop-driver.ts');
  try {
    return desktopDriver('app.menu');
  } catch (error) {
    return error;
  }
}

describe('desktopDriver', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const arch = Object.getOwnPropertyDescriptor(process, 'arch');

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    Object.defineProperty(process, 'arch', { value: 'arm64' });
    modules.clear();
    files.clear();
    resolved.clear();
  });

  afterEach(() => {
    if (platform !== undefined) Object.defineProperty(process, 'platform', platform);
    if (arch !== undefined) Object.defineProperty(process, 'arch', arch);
  });

  it('loads an addon that has every call', async () => {
    modules.set(PACKAGE, complete);
    expect(await load()).toBe(complete);
  });

  it('takes a checkout build that has every call before the platform package', async () => {
    checkout();
    const build = { ...complete };
    modules.set(CHECKOUT_BUILD, build);
    modules.set(PACKAGE, complete);
    expect(await load()).toBe(build);
  });

  it('passes over a checkout build made before a call was added, for the platform package', async () => {
    checkout();
    const { menuLevel: _level, ...stale } = complete;
    modules.set(CHECKOUT_BUILD, stale);
    modules.set(PACKAGE, complete);
    expect(await load()).toBe(complete);
  });

  it('refuses an addon built before a call was added, and says to rebuild it', async () => {
    const { menuLevel: _level, menuClick: _click, ...stale } = complete;
    modules.set(PACKAGE, stale);
    const error = (await load()) as { code?: string; message?: string };
    expect(error.code).toBe('ENGINE_FAILURE');
    expect(error.message).toContain(`${PACKAGE} has no menuLevel, menuClick`);
    expect(error.message).toContain('build:native');
  });
});
