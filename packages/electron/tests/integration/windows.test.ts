import { describe, it } from 'vitest';
import { expect } from 'e2e';
import { dataUrl, launchApp, oneWindow } from './app.ts';

const LOADED = `new BrowserWindow({ show: false }).loadURL(${JSON.stringify(dataUrl('<title>Loaded</title><h1>Loaded</h1>'))})`;

const GUARDED = '<script>onbeforeunload = (event) => event.preventDefault()</script><title>Guarded</title><button onclick="document.querySelector(\'output\').value = \'edited\'">Edit</button><output></output>';

describe('windows', () => {
  it('closes a window that a beforeunload handler holds open', async () => {
    await using context = await launchApp(`app.whenReady().then(() => { ${LOADED}; new BrowserWindow({ show: false }).loadURL(${JSON.stringify(dataUrl(GUARDED))}); });`);
    await context.app.open();
    await context.waitForScreen({ title: 'Loaded' });
    const guarded = await context.waitForScreen({ title: 'Guarded' });

    const closing = await context.app.evaluate(({ BrowserWindow }, url) => new Promise((resolve) => {
      const window = BrowserWindow.getAllWindows().find((each) => each.webContents.getURL() === url);
      window?.webContents.once('will-prevent-unload', () => resolve('held'));
      window?.once('closed', () => resolve('closed'));
      window?.close();
    }), dataUrl(GUARDED));

    expect(closing).toBe('held');
    expect(await guarded.isClosed()).toBe(false);

    await guarded.close();

    expect(await guarded.isClosed()).toBe(true);
    expect(await context.screens()).toHaveLength(1);
  });

  it('keeps the page and its state when a beforeunload handler blocks a reload', async () => {
    await using context = await launchApp(oneWindow(GUARDED));
    await context.app.open();
    await context.screen.getByRole('button', 'Edit').tap();
    await expect(context.screen.getByRole('status')).toHaveText('edited');

    await expect(context.screen.reload({ timeout: 1500 })).rejects.toThrow(/screen\.reload timed out after \d+ms/);
    await expect(context.screen.getByRole('status')).toHaveText('edited');
  });

  it('makes the window that opened a popup active again when the popup closes', async () => {
    await using context = await launchApp(`app.on('web-contents-created', (_event, contents) => contents.setWindowOpenHandler(() => ({ action: 'allow', overrideBrowserWindowOptions: { show: false } })));
    ${oneWindow(`<title>First</title><button onclick="window.open('${dataUrl('<title>Popup</title>')}')">Open popup</button>`)}`);
    await context.app.open();
    await context.app.evaluate(({ BrowserWindow }, url) => void new BrowserWindow({ show: false }).loadURL(url), dataUrl('<title>Second</title>'));
    const second = await context.waitForScreen({ title: 'Second' });
    const popup = await context.waitForScreen(() => context.screen.getByRole('button', 'Open popup').tap());

    await second.activate();
    await popup.activate();
    await popup.close();

    expect(await context.screen.isActive()).toBe(true);

    await second.activate();
    await second.close();

    expect(await context.screen.isActive()).toBe(true);
  });
});
