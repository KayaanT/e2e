import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveOptions } from '../../src/options.ts';
import { DesktopSurface } from '../../src/surface.ts';
import { fakeDriver, standIn } from '../helpers/fake-driver.ts';
import { cleanUp, last, launched, operation, scratchDir, signal, startedSurface, gone, ok, LOCKED, workerHome, windows } from '../helpers/surface.ts';

afterEach(cleanUp);

function leftDirectory(owner: string, record?: unknown, prefix = 'e2e-desktop-worker-'): string {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  writeFileSync(path.join(directory, 'owner'), owner);
  if (record !== undefined) writeFileSync(path.join(directory, 'app.json'), typeof record === 'string' ? record : JSON.stringify(record));
  return directory;
}

async function deadPid(): Promise<number> {
  const pid = standIn({ exits: true });
  await gone(pid);
  return pid;
}

describe('DesktopSurface: quitting', () => {
  it('quits the process it launched at the end of the attempt, and only that one', async () => {
    const theirs = standIn();
    const { surface, fake } = await launched({});
    await surface.close(signal, 5_000);
    expect(await gone(fake.pid)).toBe(true);
    expect(await gone(theirs, 300)).toBe(false);
    expect(fake.of('forgetProcess').map((call) => call.args[0])).toEqual([fake.pid]);
  });

  it('quits the processes the app started with it, by its launch token, and leaves the token of another launch alone', async () => {
    const { surface, fake } = await launched({}, { observe: false });
    const { token } = last<{ token: string }>(fake, 'launch')!;
    const helper = standIn();
    fake.carriers.set(helper, token);
    const other = standIn();
    fake.carriers.set(other, 'another-token');
    await surface.close(signal, 5_000);
    expect(await gone(fake.pid)).toBe(true);
    expect(await gone(helper)).toBe(true);
    expect(await gone(other, 300)).toBe(false);
  });

  it('keeps the app its own when the processes it started cannot be looked up, and quits them on the next try', async () => {
    const { surface, fake } = await launched({}, { observe: false });
    const { token } = last<{ token: string }>(fake, 'launch')!;
    const helper = standIn();
    fake.carriers.set(helper, token);
    fake.lookupFails = true;
    await expect(surface.closeApp(signal, 5_000)).rejects.toMatchObject({ code: 'ENGINE_FAILURE', message: expect.stringMatching(/launch token/) });
    fake.lookupFails = false;
    await surface.closeApp(signal, 5_000);
    expect(await gone(fake.pid)).toBe(true);
    expect(await gone(helper)).toBe(true);
  });

  it('kills nothing on an app.close() cancelled before the kill, and quits the app on the next try', async () => {
    const { surface, fake } = await launched({}, { observe: false });
    const cancelled = AbortSignal.abort();
    await expect(surface.closeApp(cancelled, 5_000)).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(await gone(fake.pid, 300)).toBe(false);
    await surface.closeApp(signal, 5_000);
    expect(await gone(fake.pid)).toBe(true);
  });

  it('refuses a key, naming no quit, when the app runs on with no window', async () => {
    const { surface, fake } = await launched({ listWindows: [windows(() => [{ id: 'w-mine', is_focused: true }]), ok([])] }, { observe: false });
    await expect(surface.pressKey('ControlOrMeta+n', operation())).rejects.toMatchObject({ code: 'NOT_ACTIONABLE', message: expect.stringMatching(/has no window/) });
    expect(fake.of('press')).toHaveLength(0);
    fake.locked = true;
    await expect(surface.pressKey('ControlOrMeta+n', operation())).rejects.toMatchObject(LOCKED);
    surface.open({});
    await expect(surface.screenshot({}, operation())).rejects.toMatchObject(LOCKED);
  });

  it('kills nothing when the app already quit on its own', async () => {
    const { surface, fake } = await launched({}, { observe: false });
    process.kill(fake.pid, 'SIGKILL');
    expect(await gone(fake.pid)).toBe(true);
    await surface.close(signal, 5_000);
  });

  it('removes the launch record once the app quit, and the state directory at dispose', async () => {
    const { surface } = await launched({}, { observe: false });
    const home = workerHome(surface);
    const record = JSON.parse(readFileSync(path.join(home, 'app.json'), 'utf8')) as { token: string; pid: number; started: number };
    expect(record).toMatchObject({ token: expect.any(String), pid: expect.any(Number), started: expect.any(Number) });
    await surface.close(signal, 5_000);
    expect(existsSync(path.join(home, 'app.json'))).toBe(false);
    await surface.dispose(signal, 5_000);
    expect(existsSync(home)).toBe(false);
  });
});

describe('DesktopSurface: sweeping what killed workers left', () => {
  it('quits the app a killed worker left running, by its launch token, and nothing else', async () => {
    const dead = await deadPid();
    const fake = fakeDriver();
    const theirs = standIn();
    const leaked = standIn();
    fake.carriers.set(theirs, 'another-token');
    fake.carriers.set(leaked, 'token-1');
    const first = leftDirectory(String(dead), { token: 'token-1' });
    const second = leftDirectory(String(dead), { pid: theirs, token: 'token-1' });
    try {
      await startedSurface(fake);
      expect(await gone(leaked)).toBe(true);
      expect(await gone(theirs, 300)).toBe(false);
      expect(existsSync(first)).toBe(false);
      expect(existsSync(second)).toBe(false);
    } finally {
      for (const directory of [first, second]) rmSync(directory, { recursive: true, force: true });
    }
  });

  it("quits the process a killed worker's record names by its id and start, though its environment cannot be read, and not a later one given that id", async () => {
    const dead = await deadPid();
    const fake = fakeDriver();
    const leaked = standIn();
    const reused = standIn();
    const directories = [
      leftDirectory(String(dead), { token: 'token-1', pid: leaked, started: fake.processStarted(leaked) }),
      leftDirectory(String(dead), { token: 'token-2', pid: reused, started: 7 }),
    ];
    try {
      await startedSurface(fake);
      expect(await gone(leaked)).toBe(true);
      expect(await gone(reused, 300)).toBe(false);
      for (const directory of directories) expect(existsSync(directory)).toBe(false);
    } finally {
      for (const directory of directories) rmSync(directory, { recursive: true, force: true });
    }
  });

  it("quits the process an agent-desktop engine's record names by its id and `ps` start time, and not a later one given that id", async () => {
    const dead = await deadPid();
    const fake = fakeDriver();
    const leaked = standIn();
    const reused = standIn();
    fake.startTimes.set(leaked, 1_795_687_200_123_456);
    fake.startTimes.set(reused, 1_795_690_800_000_000);
    const directories = [
      leftDirectory(String(dead), { token: 'token-1', pid: leaked, started: 'Thu Nov 26 10:00:00 2026' }, 'e2e-agent-desktop-'),
      leftDirectory(String(dead), { token: 'token-2', pid: reused, started: 'Thu Nov 26 10:00:00 2026' }, 'e2e-agent-desktop-'),
    ];
    try {
      await startedSurface(fake);
      expect(await gone(leaked)).toBe(true);
      expect(await gone(reused, 300)).toBe(false);
      expect(existsSync(directories[0]!)).toBe(false);
    } finally {
      for (const directory of directories) rmSync(directory, { recursive: true, force: true });
    }
  });

  it('sweeps the agent-desktop engine\'s state directories too, whose field text must not stay behind', async () => {
    const dead = await deadPid();
    const fake = fakeDriver();
    const leaked = standIn();
    fake.carriers.set(leaked, 'token-old');
    const left = leftDirectory(String(dead), { token: 'token-old' }, 'e2e-agent-desktop-');
    mkdirSync(path.join(left, 'refs'));
    writeFileSync(path.join(left, 'refs', 'fields.json'), '{"value":"ada"}');
    try {
      await startedSurface(fake);
      expect(await gone(leaked)).toBe(true);
      expect(existsSync(left)).toBe(false);
    } finally {
      rmSync(left, { recursive: true, force: true });
    }
  });

  it('keeps the launch record of a killed worker when the process lookup fails, and quits its app at the next sweep', async () => {
    const dead = await deadPid();
    const fake = fakeDriver();
    const leaked = standIn();
    fake.carriers.set(leaked, 'token-keep');
    const left = leftDirectory(String(dead), { token: 'token-keep' });
    writeFileSync(path.join(left, 'fields.json'), '{"text":"typed"}');
    try {
      fake.lookupFails = true;
      await startedSurface(fake);
      expect(await gone(leaked, 300)).toBe(false);
      expect(readdirSync(left).toSorted()).toEqual(['app.json', 'owner']);
      fake.lookupFails = false;
      await startedSurface(fake);
      expect(await gone(leaked)).toBe(true);
      expect(existsSync(left)).toBe(false);
    } finally {
      rmSync(left, { recursive: true, force: true });
    }
  });

  it('quits the app a failed dispose left running at the next init in the same process', async () => {
    const fake = fakeDriver();
    fake.startsUnreadable = true;
    const { surface } = await launched(fake, { observe: false });
    const pid = fake.pid;
    const home = workerHome(surface);
    try {
      fake.lookupFails = true;
      await expect(surface.dispose(signal, 5_000)).rejects.toThrow(/could not tell whether process/);
      expect(await gone(pid, 300)).toBe(false);
      expect(readFileSync(path.join(home, 'owner'), 'utf8')).toBe('abandoned');
      expect(readdirSync(home).toSorted()).toEqual(['app.json', 'owner']);
      fake.lookupFails = false;
      fake.startsUnreadable = false;
      await startedSurface(fake);
      expect(await gone(pid)).toBe(true);
      expect(existsSync(home)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('trusts no state directory it cannot show this user wrote: a symlink in the temporary directory is left alone', async () => {
    const dead = await deadPid();
    const fake = fakeDriver();
    const victim = standIn();
    fake.carriers.set(victim, 'token-planted');
    const planted = scratchDir();
    writeFileSync(path.join(planted, 'owner'), String(dead));
    writeFileSync(path.join(planted, 'app.json'), JSON.stringify({ token: 'token-planted' }));
    const link = path.join(tmpdir(), `e2e-desktop-worker-planted-${process.pid}`);
    symlinkSync(planted, link, 'junction');
    try {
      await startedSurface(fake);
      expect(await gone(victim, 300)).toBe(false);
      expect(existsSync(path.join(planted, 'app.json'))).toBe(true);
    } finally {
      unlinkSync(link);
    }
  });

  it("sweeps a state directory whose owner's id another process took, and records when its own worker started", async () => {
    const left = leftDirectory(`${process.pid}\n7`);
    try {
      const { surface, fake } = await startedSurface({});
      expect(existsSync(left)).toBe(false);
      const home = workerHome(surface);
      expect(readFileSync(path.join(home, 'owner'), 'utf8')).toBe(`${process.pid}\n${fake.processStarted(process.pid)}`);
    } finally {
      rmSync(left, { recursive: true, force: true });
    }
  });

  it("keeps the state directory and app of a live agent-desktop worker by the start it wrote, and sweeps one whose process id another process took since", async () => {
    const fake = fakeDriver();
    const worker = standIn();
    const app = standIn();
    const reused = standIn();
    fake.carriers.set(app, 'token-live');
    fake.startTimes.set(worker, 1_795_687_200_500_000);
    fake.startTimes.set(reused, 1_795_690_800_000_000);
    const used = leftDirectory(`${worker}\nThu Nov 26 10:00:00 2026`, { token: 'token-live' }, 'e2e-agent-desktop-');
    const left = leftDirectory(`${reused}\nThu Nov 26 10:00:00 2026`, { token: 'token-gone' }, 'e2e-agent-desktop-');
    try {
      await startedSurface(fake);
      expect(existsSync(used)).toBe(true);
      expect(await gone(app, 300)).toBe(false);
      expect(existsSync(left)).toBe(false);
    } finally {
      for (const directory of [used, left]) rmSync(directory, { recursive: true, force: true });
    }
  });

  it('sweeps the state directories of workers that are gone, a launch record cut short too, and keeps the ones in use', async () => {
    const left = leftDirectory(String(await deadPid()));
    const cut = leftDirectory(String(await deadPid()), '{"pid":');
    const used = leftDirectory(String(process.pid));
    try {
      await startedSurface({});
      expect(existsSync(left)).toBe(false);
      expect(existsSync(cut)).toBe(false);
      expect(existsSync(used)).toBe(true);
    } finally {
      for (const directory of [left, cut, used]) rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('DesktopSurface: doctor', () => {
  it('reports the driver and the permissions it holds', async () => {
    const fake = fakeDriver();
    fake.screenRecording = false;
    const surface = new DesktopSurface(resolveOptions({}), 'macos', () => fake);
    const checks = await surface.doctor({ projectRoot: process.cwd(), app: { declared: { bundleId: 'com.example.app' } }, signal });
    expect(checks).toEqual([
      { id: 'desktop-driver', status: 'pass', message: 'desktop driver 0.0.0-test' },
      { id: 'accessibility', status: 'pass', message: expect.any(String) },
      { id: 'screen-recording', status: 'warn', message: expect.stringMatching(/Screen Recording/) },
    ]);
  });

  it('fails doctor when the native driver cannot be loaded', async () => {
    const surface = new DesktopSurface(resolveOptions({}), 'macos', () => {
      throw new Error('no native driver for this machine');
    });
    const checks = await surface.doctor({ projectRoot: process.cwd(), app: { declared: { bundleId: 'com.example.app' } }, signal });
    expect(checks).toEqual([{ id: 'desktop-driver', status: 'fail', message: 'no native driver for this machine' }]);
  });

  it('fails doctor on an appPath that is no app bundle, or does not exist', async () => {
    const directory = scratchDir();
    mkdirSync(path.join(directory, 'Empty.app'));
    const surface = new DesktopSurface(resolveOptions({}), 'macos', () => fakeDriver());
    const appPath = async (app: { appPath: string }) => (await surface.doctor({ projectRoot: directory, app: { declared: app }, signal })).find((check) => check.id === 'app-path');
    expect(await appPath({ appPath: 'Empty.app' })).toMatchObject({ status: 'fail', message: expect.stringMatching(/no Contents\/Info.plist/) });
    expect(await appPath({ appPath: 'Missing.app' })).toMatchObject({ status: 'fail', message: expect.stringMatching(/does not exist/) });
  });

  it.skipIf(process.platform !== 'darwin')("fails doctor on a bundle start would refuse: no bundle id, not the target's, or no executable", async () => {
    const directory = scratchDir();
    const plist = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${body}</dict></plist>`;
    const named = '<key>CFBundleIdentifier</key><string>dev.e2e.built</string><key>CFBundleExecutable</key><string>Built</string>';
    for (const [name, body] of [['Anonymous.app', ''], ['Built.app', named], ['Partial.app', named]] as const) {
      mkdirSync(path.join(directory, name, 'Contents', 'MacOS'), { recursive: true });
      writeFileSync(path.join(directory, name, 'Contents', 'Info.plist'), plist(body));
    }
    writeFileSync(path.join(directory, 'Built.app', 'Contents', 'MacOS', 'Built'), '', { mode: 0o755 });
    mkdirSync(path.join(directory, 'Copied.app', 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(path.join(directory, 'Copied.app', 'Contents', 'Info.plist'), plist(named));
    writeFileSync(path.join(directory, 'Copied.app', 'Contents', 'MacOS', 'Built'), '', { mode: 0o644 });
    mkdirSync(path.join(directory, 'Unnamed.app', 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(path.join(directory, 'Unnamed.app', 'Contents', 'Info.plist'), plist('<key>CFBundleIdentifier</key><string>dev.e2e.unnamed</string>'));
    writeFileSync(path.join(directory, 'Unnamed.app', 'Contents', 'MacOS', 'Unnamed'), '', { mode: 0o755 });
    const surface = new DesktopSurface(resolveOptions({}), 'macos', () => fakeDriver());
    const appPath = async (app: { appPath: string; bundleId?: string }) => (await surface.doctor({ projectRoot: directory, app: { declared: app }, signal })).find((check) => check.id === 'app-path');
    expect(await appPath({ appPath: 'Anonymous.app' })).toMatchObject({ status: 'fail', message: expect.stringMatching(/declares no CFBundleIdentifier/) });
    expect(await appPath({ appPath: 'Built.app', bundleId: 'com.example.other' })).toMatchObject({ status: 'fail', message: expect.stringMatching(/is not the CFBundleIdentifier "dev.e2e.built"/) });
    expect(await appPath({ appPath: 'Built.app', bundleId: 'dev.e2e.built' })).toMatchObject({ status: 'pass' });
    expect(await appPath({ appPath: 'Partial.app' })).toMatchObject({ status: 'fail', message: expect.stringMatching(/has no executable Contents\/MacOS\/Built/) });
    expect(await appPath({ appPath: 'Copied.app' })).toMatchObject({ status: 'fail', message: expect.stringMatching(/is not an executable file/) });
    expect(await appPath({ appPath: 'Unnamed.app' })).toMatchObject({ status: 'pass' });
    symlinkSync(path.join(directory, 'Unnamed.app'), path.join(directory, 'Link.app'));
    expect(await appPath({ appPath: 'Link.app' })).toMatchObject({ status: 'pass' });
    rmSync(path.join(directory, 'Unnamed.app', 'Contents', 'MacOS', 'Unnamed'));
    expect(await appPath({ appPath: 'Unnamed.app' })).toMatchObject({ status: 'fail', message: expect.stringMatching(/has no executable Contents\/MacOS\/Unnamed/) });
  });
});
