import { launch as launchCore, prepare, type Context } from '@e2e-dev/core';
import type { Engine, EngineSessionHandle, ViewportSize as CoreViewportSize } from '@e2e-dev/core/engine';
import { createTest, defineConfig, test as baseTest, type Context as TestContext } from 'e2e';
import type { Locator } from '@e2e-dev/core';
import { mobile, test, type MobileContext, type MobileContextMembers, type MobileEngine, type MobileFixtures, type ViewportSize } from '../../src/index.ts';
import type {
  MobileContext as EntryContext,
  MobileExtension,
  MobileEngine as EntryMobileEngine,
  MobileHandle,
  MobileLaunchOptions,
  MobileResource,
  RemoteKey,
  ViewportSize as EntryViewportSize,
} from '../../src/engine-entry.ts';

void (mobile({ platform: 'ios' }) satisfies MobileEngine);
void (mobile({ platform: 'ios' }) satisfies Engine<MobileResource, string, MobileExtension>);
void (mobile({ platform: 'ios' }) satisfies Engine<MobileResource>);
declare const handle: Engine<MobileResource, string, MobileExtension, MobileLaunchOptions>;
handle satisfies MobileEngine;
handle satisfies EntryMobileEngine;
declare const opened: MobileHandle;
opened satisfies EngineSessionHandle<MobileExtension>;
mobile({ platform: 'ios' }).platform satisfies 'ios' | undefined;
// @ts-expect-error an iOS handle isn't an Android one
mobile({ platform: 'ios' }).platform satisfies 'android' | undefined;

declare const mobileContext: MobileContext;
declare const entryContext: EntryContext;
declare const fixtures: MobileFixtures;
// @ts-expect-error viewport belongs to the screen
mobileContext.viewport();
void (mobileContext.screen.viewport() satisfies Promise<ViewportSize>);
void (entryContext.screen.viewport() satisfies Promise<ViewportSize>);
void (fixtures.context.screen.viewport() satisfies Promise<ViewportSize>);
fixtures.context.metadata.deviceId satisfies string;
fixtures.context.platform satisfies 'ios' | 'android';
fixtures.context satisfies TestContext;
void (fixtures.context.storage.clear() satisfies Promise<void>);
await using devices = prepare(mobile({ platform: 'ios' }));
const phone = await launchCore(devices);
phone satisfies Context<MobileEngine<'ios'>>;
phone satisfies Context;
const sibling = await launchCore(devices, { storage: await phone.storage.get(), overrides: { device: 'iPhone 17 Pro' } });
sibling.platform satisfies 'ios';
void (sibling.screen.keyboard.dismiss() satisfies Promise<void>);
void (sibling.screen.viewport() satisfies Promise<ViewportSize>);
// @ts-expect-error the mobile engine has one screen
void sibling.screens();
// @ts-expect-error launched contexts have no test name
sibling.name satisfies unknown;
// @ts-expect-error the engine contributes no top-level device fixture
void (fixtures.device.viewport() satisfies Promise<ViewportSize>);

type Exact<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
true satisfies Exact<ReturnType<MobileContext['screen']['viewport']>, Promise<ViewportSize>>;
true satisfies Exact<ViewportSize, CoreViewportSize>;
true satisfies Exact<EntryViewportSize, ViewportSize>;
declare const viewport: Awaited<ReturnType<MobileContext['screen']['viewport']>>;
viewport.width satisfies number;
viewport.height satisfies number;
// @ts-expect-error viewport is a read with no options or dimensions to set.
void mobileContext.screen.viewport({ width: 390, height: 844 });
// @ts-expect-error viewport dimensions are readonly.
viewport.width = 400;
// @ts-expect-error viewport dimensions are readonly.
viewport.height = 800;

void (mobileContext.screen.keyboard.type('jane@example.com') satisfies Promise<void>);
void (mobileContext.screen.keyboard.press('Backspace') satisfies Promise<void>);
declare const secret: import('@e2e-dev/core/engine').Secret;
// @ts-expect-error keyboard.type takes plain text; a Secret goes through locator.fill.
void mobileContext.screen.keyboard.type(secret);
// @ts-expect-error keyboard.press takes a key name, not an Android key code.
void mobileContext.screen.keyboard.press(67);
// @ts-expect-error screen.keyboard is readonly.
mobileContext.screen.keyboard = entryContext.screen.keyboard;

void mobileContext.pressRemote('menu');
// @ts-expect-error pressRemote takes the lowercase remote keys, not the keyboard's capitalised names
void mobileContext.pressRemote('Menu');
void mobileContext.pressButton('volume-up');
// @ts-expect-error pressButton takes the closed list of phone buttons; mute and the media keys are not on it
void mobileContext.pressButton('mute');
'play-pause' satisfies RemoteKey;

true satisfies Exact<MobileContext['lock'], () => Promise<void>>;
true satisfies Exact<MobileContext['unlock'], () => Promise<void>>;
true satisfies Exact<MobileContext['isLocked'], () => Promise<boolean>>;
true satisfies Exact<EntryContext['lock'], () => Promise<void>>;
true satisfies Exact<EntryContext['unlock'], () => Promise<void>>;
true satisfies Exact<EntryContext['isLocked'], () => Promise<boolean>>;
true satisfies Exact<MobileFixtures['context']['lock'], () => Promise<void>>;
true satisfies Exact<MobileFixtures['context']['isLocked'], () => Promise<boolean>>;
// @ts-expect-error lock takes no duration, unlike Appium's lock(seconds): wait between lock() and unlock().
void mobileContext.lock(5);
// @ts-expect-error isLocked takes no arguments.
void mobileContext.isLocked(true);

fixtures.context.screen satisfies MobileFixtures['screen'];
void (fixtures.launch({ name: 'second' }) satisfies Promise<MobileFixtures['context']>);
test('a mobile context drives its device through its own members', async ({ context, screen, launch }) => {
  context satisfies MobileContextMembers;
  screen satisfies MobileFixtures['screen'];
  void (screen.locator('id=ABOUT') satisfies Locator);
  void (screen.keyboard.isShown() satisfies Promise<boolean>);
  await screen.keyboard.dismiss();
  // @ts-expect-error the keyboard and agent-device selectors moved onto screen
  context.keyboard satisfies unknown;
  // @ts-expect-error screen.keyboard.isShown() replaces it
  void context.isKeyboardShown();
  // @ts-expect-error screen.locator() replaces it
  void context.locator('id=ABOUT');
  await context.setLocale('pl-PL');
  const second = await launch({ name: 'second', overrides: { device: 'iPhone 17 Pro' } });
  second satisfies MobileContextMembers;
  second.platform satisfies 'ios' | 'android';
  await second.app.install();
  await second.dispose();
});

const mobileConfig = { targets: [{ engine: mobile({ platform: 'ios' }) }] } as const;
const configTest = baseTest.extend<{}, {}, typeof mobileConfig>();
configTest('reads the mobile context', async ({ context }) => { context.screen satisfies MobileFixtures['screen']; });
configTest.beforeAll(async ({ platform }) => { platform satisfies unknown; });
// @ts-expect-error device is not a fixture
configTest.beforeAll(async ({ device: workerDevice }) => { await workerDevice.lock(); });
// @ts-expect-error context is a test fixture: a suite hook does not get it
configTest.beforeAll(async ({ context }) => { context.name satisfies unknown; });

const createdMobileTest = createTest(defineConfig({ targets: [{ engine: mobile({ platform: 'ios' }) }] }));
createdMobileTest('preserves mobile context on launch()', async ({ launch }) => {
  const second = await launch({ name: 'second' });
  await second.setLocale('pl-PL');
  await second.app.install();
  await second.dispose();
});

configTest('opens, links, and closes', async ({ app, context, screen }) => {
  await app.open();
  await app.open({ restart: true, launchArguments: ['-flag'], permissions: { camera: 'grant' }, timeout: 60_000 });
  await context.app.install('./build/App.app', { reinstall: true });
  await app.isInstalled('dev.example') satisfies boolean;
  await app.uninstall() satisfies boolean;
  // @ts-expect-error use app.open
  await context.openApp('com.apple.Preferences');
  await screen.navigate('myapp://orders/42', { app: 'dev.example', timeout: 10_000 });
  await screen.back({ timeout: 5_000 });
  await app.close();
  await app.open({ app: 'Settings', restart: true, permissions: 'all' });
  // @ts-expect-error An app id is a string.
  void app.open({ app: 42 });
  // @ts-expect-error context.deliverLink() is screen.navigate() now
  void context.deliverLink('myapp://orders/42');
  // @ts-expect-error context.closeApp() is app.close() now
  void context.closeApp();
  // @ts-expect-error context.installApp() is app.install() now
  void context.installApp();
  // @ts-expect-error context.back() is screen.back() now
  void context.back();
  // @ts-expect-error the context stays open across app closes: there is no context.restart()
  void context.restart();
});
