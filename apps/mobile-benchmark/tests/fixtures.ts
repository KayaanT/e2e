import type { MobileContext } from '@e2e-dev/mobile';
import { test as base } from '@e2e-dev/mobile';
import { expect } from 'e2e';

export { expect } from 'e2e';

export const BUILDS: Readonly<Record<string, string | undefined>> = {
  ios: process.env.E2E_MOBILE_BENCHMARK_IOS_APP,
  android: process.env.E2E_MOBILE_BENCHMARK_ANDROID_APP,
};

const installed = new Set<string>();

export const test = base.extend<{ build: undefined }>({
  build: [
    async ({ context, platform }, use) => {
      const build = BUILDS[platform];
      const { deviceId } = context.unstable_raw;
      if (build !== undefined && !installed.has(deviceId)) {
        await context.app.install(build);
        installed.add(deviceId);
      }
      await use(undefined);
    },
    { auto: true },
  ],
});

export async function openScenario(
  context: MobileContext,
  name: string,
  launch: () => Promise<void> = async () => {
    await context.app.close();
    await context.app.open();
  },
): Promise<void> {
  const { screen } = context;
  await launch();
  const row = screen.getByLabel(`${name}. `, { exact: false });
  await expect(row).toBeVisible();
  const shown = name === 'Bottom Tabs' ? screen.getByTestId('home-tab-content') : screen.getByText(name);
  const opened = async (): Promise<boolean> => (await row.isHidden()) && (await shown.isVisible());
  await row.tap();
  try {
    await expect.poll(opened, { timeout: 10_000 }).toBe(true);
  } catch {
    if (await row.isHidden()) {
      await screen.back();
      await expect.poll(async () => (await row.isVisible()) || (await opened()), { timeout: 5_000 }).toBe(true);
      if (await opened()) return;
    }
    await row.tap();
    await expect.poll(opened, { timeout: 10_000 }).toBe(true);
  }
}
