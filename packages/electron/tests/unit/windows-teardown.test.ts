import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { call, testSurface } from './helpers/surface.ts';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rm: vi.fn(fs.rm) };
});
const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

const platform = process.platform;
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  vi.useFakeTimers();
});
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform });
  vi.useRealTimers();
  vi.mocked(rm).mockReset().mockImplementation(fs.rm);
});

function failWith(code: string): () => Promise<never> {
  return () => Promise.reject(Object.assign(new Error(code), { code }));
}

it('retries a locked profile until the helpers holding it exit', async () => {
  const surface = testSurface();
  const directory = surface.dataDirectory();
  writeFileSync(path.join(directory, 'Cookies'), '');
  vi.mocked(rm).mockImplementationOnce(failWith('EPERM')).mockImplementationOnce(failWith('EBUSY'));

  const disposed = surface.dispose({ signal: new AbortController().signal });
  await vi.advanceTimersByTimeAsync(200);
  await disposed;
  expect(existsSync(directory)).toBe(false);
});

it('fails at once on an error that waiting cannot fix', async () => {
  const surface = testSurface();
  vi.mocked(rm).mockImplementationOnce(failWith('EACCES'));

  await expect(surface.reset(call())).rejects.toMatchObject({ code: 'EACCES' });
});

it('stops retrying once storage.clear() is cancelled and leaves the data alone', async () => {
  const surface = testSurface();
  const file = path.join(surface.dataDirectory(), 'Cookies');
  writeFileSync(file, '');
  const controller = new AbortController();
  vi.mocked(rm).mockImplementationOnce(() => {
    controller.abort();
    return failWith('EPERM')();
  });

  const cleared = expect(surface.reset(call(5_000, controller.signal))).rejects.toMatchObject({ code: 'CANCELLED' });
  await vi.advanceTimersByTimeAsync(100);
  await cleared;
  await surface.closeApp(call());
  expect(existsSync(file)).toBe(true);
});

it('recreates the profile when deletion uses up the storage.clear() budget', async () => {
  const surface = testSurface();
  const directory = surface.dataDirectory();
  writeFileSync(path.join(directory, 'Cookies'), '');
  vi.mocked(rm).mockImplementationOnce(async (target, options) => {
    await fs.rm(target, options);
    vi.advanceTimersByTime(1_000);
  });

  await surface.reset(call(1_000));
  expect(readdirSync(directory)).toEqual([]);
});
