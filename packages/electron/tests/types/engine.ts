import { launch } from '@e2e-dev/core';
import { createTest, defineConfig, expect, test as baseTest } from 'e2e';
import { electron, test, type ElectronContextMembers, type ElectronScreen } from '../../src/index.ts';

electron().platform satisfies 'electron' | undefined;

void electron({ touchscreen: true });
void electron({ touchscreen: undefined });
// @ts-expect-error touchscreen must be a boolean
void electron({ touchscreen: 'yes' });

test('a window the app opens on its own is a screen, waited for by title or URL', async ({ context }) => {
  const updates = await context.waitForScreen({ title: 'Updates', url: /updates\.html$/ });
  updates satisfies ElectronScreen;
  void (updates.reload() satisfies Promise<void>);
  void (updates.isActive() satisfies Promise<boolean>);
  (await context.screens())[0] satisfies ElectronScreen | undefined;
});

test('the app is on app, its windows on screens, dialogs and downloads on context', async ({ app, context, screen }) => {
  context satisfies ElectronContextMembers;
  // @ts-expect-error Windows are screens.
  void context.windows();
  // @ts-expect-error a CSS locator queries one window: `screen.locator()`
  void context.locator('#id');
  app.userDataDir satisfies string;
  context.app.userDataDir satisfies string;
  void (app.open({ launchArguments: ['--lang=de'], env: { A: '1' }, cwd: '.' }) satisfies Promise<void>);
  void (app.open({ restart: true }) satisfies Promise<void>);
  void (app.close() satisfies Promise<void>);
  await app.evaluate((main) => main.app.getName()) satisfies string;
  void (app.menu.items() satisfies Promise<readonly unknown[]>);
  // @ts-expect-error open takes Electron's launch options
  void app.open({ bogus: true });
  // @ts-expect-error `app.open()` replaces it
  void context.launch();
  // @ts-expect-error `app.userDataDir` replaces it
  context.userDataDir satisfies unknown;
  // @ts-expect-error `app.evaluate()` replaces it
  void context.evaluate(() => 1);
  // @ts-expect-error `app.menu` replaces it
  context.menu satisfies unknown;
  // @ts-expect-error `screen.waitForURL()` replaces it
  void context.waitForURL('/');
  void (screen.waitForURL(/index/) satisfies Promise<void>);
  await expect(screen).toHaveURL(/index/);
  await expect(screen).not.toHaveTitle('Gone');
  // @ts-expect-error input goes to one window: `screen.keyboard` and `screen.mouse`
  context.keyboard satisfies unknown;
  context.platform satisfies 'electron';
  context.metadata.version satisfies string | undefined;
  await expect(screen.locator('body')).toHaveClass('home');
  // @ts-expect-error toHaveClass moved to expect(locator)
  await expect(screen).toHaveClass(screen.locator('body'), 'home');
  // @ts-expect-error window assertions belong to a screen
  await expect(context).toHaveTitle('Home');
  await screen.keyboard.type('a', { delay: 10 });
  await screen.keyboard.down('Shift');
  await screen.keyboard.insertText('ą');
  await screen.mouse.move(1, 2);
});

// @ts-expect-error Electron has no engine-specific fixture alias
test('no alias', ({ electron: alias }) => { alias satisfies unknown; });

// @ts-expect-error context is a test fixture: a suite hook does not get it
test.beforeAll(({ context }) => { context satisfies unknown; });
const electronConfig = { targets: [{ engine: electron() }] } as const;
const electronConfigTest = baseTest.extend<{}, {}, typeof electronConfig>();
electronConfigTest('reads the electron context', async ({ context }) => { await context.screens(); });
// @ts-expect-error context is a test fixture: a suite hook does not get it
electronConfigTest.beforeAll(({ context }) => { context satisfies unknown; });

const createdElectronTest = createTest(defineConfig({ targets: [{ engine: electron() }] }));
createdElectronTest('preserves electron context on launch()', async ({ launch: launchClient }) => {
  const second = await launchClient({ name: 'second' });
  await second.waitForScreen({ title: 'Updates' });
  await second.app.open({ launchArguments: ['--lang=de'] });
  await second.dispose();
});

export async function launchedApp(): Promise<void> {
  const context = await launch(electron());
  await context.app.open();
  await context.app.close();
  await context.app.open({ launchArguments: ['--lang=de'] });
  context.app.userDataDir satisfies string;
  // @ts-expect-error open takes Electron's launch options
  await context.app.open({ bogus: true });
  await context.dispose();
}
