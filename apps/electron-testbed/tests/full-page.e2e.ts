import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from '@e2e-dev/electron';
import { expect } from 'e2e';

const SNAPSHOTS = path.join(import.meta.dirname, 'full-page.e2e.ts-snapshots');

const NAME = `scrolled-masks-${randomUUID()}`;

const STORED = path.join(SNAPSHOTS, `${NAME}-electron-${process.platform}.png`);

function page({ title, near, far, scrolled }: { readonly title: string; readonly near: string; readonly far: string; readonly scrolled: boolean }): string {
  return `data:text/html,${encodeURIComponent(`<title>${title}</title><body style="margin: 0; background: white"${scrolled ? ' onload="scrollTo(0, 600)"' : ''}>
  <div style="height: 100px"></div>
  <div data-testid="near" style="margin-left: 20px; width: 120px; height: 40px; background: ${near}"></div>
  <div style="height: 1200px"></div>
  <div data-testid="far" style="margin-left: 60px; width: 120px; height: 40px; background: ${far}"></div>
  <div style="height: 600px"></div>
</body>`)}`;
}

test.afterEach(() => {
  rmSync(STORED, { force: true });
});

test('paints masks at their elements\' positions on a scrolled page during a whole-page comparison', async ({ app, screen }) => {
  await app.open({ launchArguments: ['--force-device-scale-factor=1'] });
  const load = (url: string) => app.evaluate(({ BrowserWindow }, address) => BrowserWindow.getAllWindows()[0]?.loadURL(address), url);

  await load(page({ title: 'Reference', near: '#ff00ff', far: '#ff00ff', scrolled: false }));
  await expect(screen).toHaveTitle('Reference');

  mkdirSync(SNAPSHOTS, { recursive: true });
  copyFileSync(await screen.screenshot({ fullPage: true }), STORED);

  await load(page({ title: 'Scrolled', near: 'rgb(0, 0, 255)', far: 'rgb(0, 128, 0)', scrolled: true }));
  await expect(screen).toHaveTitle('Scrolled');
  await expect(screen.getByTestId('near')).not.toBeInViewport();

  await expect(screen).toHaveScreenshot(NAME, {
    fullPage: true,
    mask: [screen.getByTestId('near'), screen.getByTestId('far')],
  });
  await expect(screen.getByTestId('near')).not.toBeInViewport();
});
