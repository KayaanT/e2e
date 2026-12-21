import { BUILDS, expect, openScenario, test } from './fixtures.ts';

const APP_ID = 'dev.e2e.benchmark';

const MISSING_ID = 'dev.e2e.benchmark.missing';

test.describe('device fixture', () => {
  test.beforeEach(async ({ context }) => {
    await openScenario(context, 'Control Inventory');
  });

  test('setAppearance flips the color scheme the app reads', { platforms: ['ios'] }, async ({ context, screen }) => {
    const scheme = screen.getByTestId('color-scheme');
    await expect(scheme).toHaveText('scheme: light');
    try {
      await context.setAppearance('dark');
      await expect(scheme).toHaveText('scheme: dark');
    } finally {
      await context.setAppearance('light');
    }
    await expect(scheme).toHaveText('scheme: light');
  });

  test('setOrientation rotates the window and viewport dimensions', async ({ context, screen }) => {
    const orientation = screen.getByTestId('orientation');
    await expect(orientation).toHaveText('orientation: portrait');
    const portrait = await screen.viewport();
    expect(Number.isFinite(portrait.width)).toBe(true);
    expect(Number.isFinite(portrait.height)).toBe(true);
    expect(portrait.width).toBeGreaterThan(0);
    expect(portrait.height).toBeGreaterThan(portrait.width);
    try {
      await context.setOrientation('landscape-left');
      await expect(orientation).toHaveText('orientation: landscape');
      expect(await screen.viewport()).toEqual({ width: portrait.height, height: portrait.width });
    } finally {
      await context.setOrientation('portrait');
    }
    await expect(orientation).toHaveText('orientation: portrait');
    expect(await screen.viewport()).toEqual(portrait);
  });

  test('the clipboard reads back what was written', { platforms: ['ios'] }, async ({ context }) => {
    const text = `e2e clipboard ${Date.now()}`;
    await context.setClipboard(text);
    expect(await context.clipboard()).toBe(text);
  });

  let startingLocale: string | undefined;

  test('setLocale relaunches the app in the new locale', { platforms: ['ios'] }, async ({ context, screen }) => {
    const locale = screen.getByTestId('locale');
    await screen.getByTestId('tab-device').tap();
    await expect(locale).toHaveText(/^locale: [a-z]{2,3}(-[A-Za-z0-9]+)*$/);
    startingLocale = ((await locale.textContent()) ?? '').trim();
    const [target, expected] = startingLocale === 'locale: en-FR' ? ['de-DE', 'en-DE'] : ['fr-FR', 'en-FR'];
    await context.setLocale(target);
    await openScenario(context, 'Control Inventory');
    await screen.getByTestId('tab-device').tap();
    await expect(locale).toHaveText(`locale: ${expected}`);
  });

  test('the next test returns to the locale the device started in', { platforms: ['ios'] }, async ({ screen }) => {
    const locale = screen.getByTestId('locale');
    await screen.getByTestId('tab-device').tap();
    if (startingLocale === undefined) {
      await expect(locale).not.toHaveText(/^locale: en-(FR|DE)$/);
    } else {
      await expect(locale).toHaveText(startingLocale);
    }
  });

  test('home leaves the app, app.open brings it back where it was', async ({ app, context, screen }) => {
    expect((await context.foregroundApp()).bundleId).toBe(APP_ID);
    await context.home();
    await app.open();
    expect((await context.foregroundApp()).bundleId).toBe(APP_ID);
    await expect(screen.getByTestId('inventory-header')).toBeVisible();
  });

  test('foregroundApp sees the home screen after home()', { platforms: ['android'] }, async ({ context }) => {
    await context.home();
    expect((await context.foregroundApp()).bundleId).not.toBe(APP_ID);
  });

  test('closeApp then openApp relaunches on the home list', async ({ app, context, screen }) => {
    await app.close();
    await app.open();
    expect((await context.foregroundApp()).bundleId).toBe(APP_ID);
    await expect(screen.getByTestId('Login Form')).toBeVisible();
    await expect(screen.getByTestId('inventory-header')).toBeHidden();
  });

  test('closeApp leaves the next commands on the same device', async ({ app, context, platform, screen }) => {
    await app.close();
    if (platform === 'ios') await context.clearKeychain();
    await context.storage.clear();
    await app.open();
    expect((await context.foregroundApp()).bundleId).toBe(APP_ID);
    await expect(screen.getByTestId('Login Form')).toBeVisible();
  });

  test('foregroundApp after closeApp reports the closed session as APP_NOT_OPEN', async ({ app, context }) => {
    await app.close();
    const lost = await context.foregroundApp().then(
      () => undefined,
      (error: unknown) => error as { code?: string },
    );
    expect(lost?.code).toBe('APP_NOT_OPEN');
  });

  test('openLink opens the scenario a deep link names', async ({ context, screen }) => {
    await screen.navigate('e2e-benchmark://login-form');
    const prompt = screen.getByRole('button', 'Open');
    const email = screen.getByTestId('email-input');
    await expect
      .poll(async () => {
        if (await prompt.isVisible()) await prompt.tap();
        return email.isVisible();
      }, { timeout: 10_000 })
      .toBe(true);
    expect((await context.foregroundApp()).bundleId).toBe(APP_ID);
    await expect(screen.getByTestId('inventory-header')).toBeHidden();
  });

  test('Control Inventory shows no launch arguments on a normal launch', async ({ screen }) => {
    await expect(screen.getByTestId('inventory-header')).toBeVisible();
    await expect(screen.getByTestId('launch-arguments')).toBeHidden();
  });

  test('openApp hands named launch arguments to the app as user defaults', { platforms: ['ios'] }, async ({ app, context }) => {
    await openScenario(context, 'Control Inventory', async () => {
      await app.close();
      await app.open({ launchArguments: { e2eQuoted: '(draft)', e2eFlag: true, e2eCount: -1, e2eList: ['fr', 'a b'] } });
    });
    await expect(context.screen.getByTestId('launch-arguments')).toHaveText(
      'e2eQuoted="(draft)" e2eFlag="YES" e2eCount="-1" e2eList=["fr","a b"]',
    );
  });

  test('isAppInstalled finds the app under test and no app that is absent', async ({ app }) => {
    expect(await app.isInstalled()).toBe(true);
    expect(await app.isInstalled(APP_ID)).toBe(true);
    expect(await app.isInstalled(MISSING_ID)).toBe(false);
    expect(await app.uninstall(MISSING_ID)).toBe(false);
  });

  test('uninstallApp removes the app until installApp puts it back', async ({ app, context, platform, screen }) => {
    test.skip(BUILDS[platform] === undefined, 'no build to reinstall the app from');
    try {
      expect(await app.uninstall()).toBe(true);
      expect(await app.isInstalled()).toBe(false);
    } finally {
      await app.install();
    }
    expect(await app.isInstalled()).toBe(true);
    await app.open();
    expect((await context.foregroundApp()).bundleId).toBe(APP_ID);
    await expect(screen.getByTestId('Login Form')).toBeVisible();
  });

  test('device.back pops the scenario', async ({ screen }) => {
    await screen.back();
    await expect(screen.getByTestId('Control Inventory')).toBeVisible();
    await expect(screen.getByTestId('inventory-header')).toBeHidden();
  });

  test('unstable_raw reaches the test session through the raw driver', async ({ context, platform }) => {
    const { client, session, deviceId, deviceName } = context.unstable_raw;
    expect(platform).toBe(context.unstable_raw.platform);
    const own = (await client.sessions.list()).find((entry) => entry.name === session);
    expect(own?.device).toMatchObject({ id: deviceId, name: deviceName });
    const { nodes } = await client.capture.snapshot({});
    expect(nodes.some((node) => node.identifier === 'inventory-header')).toBe(true);
  });

  test('setNetwork and setAirplaneMode change what the app sees', { platforms: ['android'] }, async ({ context, screen }) => {
    const reconnect = { timeout: 30_000 };
    await screen.getByTestId('tab-device').tap();
    const network = screen.getByTestId('network-state');
    const type = screen.getByTestId('network-type');
    await expect(network).toHaveText('network: connected');
    await expect(type).toHaveText('network type: wifi', reconnect);
    try {
      await context.setNetwork('offline');
      await expect(type).toHaveText(/^network type: (cellular|none)$/);
      await context.setNetwork('online');
      await expect(type).toHaveText('network type: wifi', reconnect);
      await context.setAirplaneMode(true);
      await expect(network).toHaveText('network: disconnected');
    } finally {
      await context.setAirplaneMode(false);
      await context.setNetwork('online');
    }
    await expect(type).toHaveText('network type: wifi', reconnect);
  });

  test('setLocation and clearLocation change what the app reads', async ({ context, screen }) => {
    await screen.getByTestId('tab-device').tap();
    await context.setPermission('location', 'grant');
    const read = screen.getByTestId('read-location');
    const status = screen.getByTestId('location-status');
    const noAccess = screen.getByRole('button', 'Close');
    const readsBack = async (expected: RegExp): Promise<void> => {
      await expect
        .poll(async () => {
          if (await noAccess.isVisible()) await noAccess.tap();
          const text = (await status.allTextContents())[0] ?? '';
          if (text !== 'location: reading' && !expected.test(text)) await read.tap();
          return text;
        }, { timeout: 60_000 })
        .toMatch(expected);
    };
    try {
      await context.setLocation({ latitude: 52.2297, longitude: 21.0122 });
      await readsBack(/^location: 52\.2297, 21\.0122$/);
      await context.setLocation({ latitude: 37.7749, longitude: -122.4194 });
      await readsBack(/^location: 37\.7749, -122\.4194$/);
    } finally {
      await context.clearLocation();
    }
    await readsBack(/^location: (unavailable|permission denied)/);
  });

  test('enrollBiometrics and setBiometrics answer a biometric prompt', { platforms: ['ios'] }, async ({ context, screen }) => {
    await screen.getByTestId('tab-device').tap();
    const status = screen.getByTestId('biometrics-status');
    await context.enrollBiometrics('faceid', true);
    try {
      await screen.getByTestId('unlock-biometrics').tap();
      await expect(status).toHaveText('biometrics: authenticating');
      await expect
        .poll(
          async () => {
            await context.setBiometrics('faceid', 'match');
            return status.textContent();
          },
          { timeout: 10_000 },
        )
        .toBe('biometrics: unlocked');
    } finally {
      await context.enrollBiometrics('faceid', false);
    }
  });

  test('pressButton shows the volume panel on Android', { platforms: ['android'] }, async ({ context, screen }) => {
    const media = screen.getByRole('slider', { name: 'Media' });
    await context.pressButton('volume-up');
    await expect(media).toBeVisible();
    await context.pressButton('volume-down');
    await expect(media).toBeHidden({ timeout: 10_000 });
  });

  test('pressButton is refused on an iOS simulator', { platforms: ['ios'] }, async ({ context }) => {
    const refused = await context.pressButton('volume-up').then(() => undefined, (error: unknown) => error);
    expect(refused).toHaveProperty('code', 'UNSUPPORTED_CAPABILITY');
  });
});
