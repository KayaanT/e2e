import { readFileSync } from 'node:fs';
import { decodeSync } from '@swc/anyfiles-image';
import { describe, it } from 'vitest';
import { expect } from 'e2e';
import { dataUrl, launchApp, scriptedModel, SHOWN, SHOWN_MS, toolCall } from './app.ts';

const RED_FRAME = '<iframe style="border:0;width:200px;height:100px" srcdoc="<body style=margin:0;background:red>"></iframe>';

const PASSWORD = '<input type="password" value="hunter2" style="display:block;border:0;width:200px;height:40px;background:red">';

const RED_THEN_GREEN = '<body style="margin:0;overflow-x:hidden"><div style="height:2000px;background:rgb(255,0,0)"></div><div style="height:2000px;background:rgb(0,128,0)"></div></body>';

type Inspected = {
  readonly width: number;
  readonly height: number;
  readonly red: number;
  at(x: number, y: number): number[];
};

type ToolResultPart = {
  readonly type: string;
  readonly output?: { readonly type: string; readonly value?: string | readonly { readonly type: string; readonly data?: { readonly data?: unknown } }[] };
};

function pageApp(html: string, { width, height, scale }: { readonly width: number; readonly height: number; readonly scale: number }, options: Parameters<typeof launchApp>[1] = {}) {
  return launchApp(`require('electron').Menu.setApplicationMenu(null);
app.whenReady().then(() => new BrowserWindow({ show: ${SHOWN}, width: ${width}, height: ${height} }).loadURL(${JSON.stringify(dataUrl(html))}));`, {
    ...options,
    app: { appPath: '.', launchArguments: [`--force-device-scale-factor=${scale}`] },
  });
}

function smallWindow(html: string) {
  return launchApp(`app.whenReady().then(() => new BrowserWindow({ show: ${SHOWN}, width: 300, height: 200 }).loadURL(${JSON.stringify(dataUrl(html))}));`);
}

function inspect(png: Uint8Array): Inspected {
  const { width, height, data } = decodeSync(png);
  const channels = data.length / (width * height);
  let red = 0;

  for (let offset = 0; offset < data.length; offset += channels) {
    const [r = 0, g = 0] = data.subarray(offset, offset + 2);

    if (r > 200 && g < 50) {
      red += 1;
    }
  }

  return { width, height, red, at: (x, y) => [...data.subarray((y * width + x) * channels, (y * width + x) * channels + 3)] };
}

function inspectFile(file: string): Inspected {
  return inspect(readFileSync(file));
}

function onMasks(reaction: string): string {
  return `<script>new MutationObserver((records) => { for (const record of records) for (const node of record.addedNodes) if (node.popover) { ${reaction} } }).observe(document.documentElement, { childList: true });</script>`;
}

describe('masks', () => {
  it('withholds a screenshot when the page removes the masks', async () => {
    await using context = await smallWindow(`<body style="margin:0"><iframe style="border:0;width:300px;height:200px" srcdoc="<body style=margin:0;background:red>"></iframe>${onMasks('node.remove();')}</body>`);
    await context.app.open();

    await expect(context.screen.screenshot()).rejects.toThrow(/the masks did not last through the screenshot/);
  });

  it('paints over a frame in a page whose root is zoomed', async () => {
    const page = '<html style="zoom:2"><body style="margin:0"><div style="height:20px"></div><iframe style="border:0;margin-left:30px;width:100px;height:50px" srcdoc="<body style=margin:0;background:red>"></iframe></body></html>';
    await using context = await launchApp(`app.whenReady().then(() => new BrowserWindow({ show: ${SHOWN}, width: 400, height: 300 }).loadURL(${JSON.stringify(dataUrl(page))}));`);
    await context.app.open();

    expect(inspectFile(await context.screen.screenshot()).red).toBe(0);
  });

  it('paints its masks over the app\'s own !important styles', async () => {
    await using context = await smallWindow('<title>Start</title>');
    await context.app.open();

    for (const rule of ['[popover]{opacity:0 !important}', 'div{opacity:0 !important}', 'div{background:transparent !important}', 'div{visibility:hidden !important}']) {
      await context.app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows()[0]?.loadURL(url), dataUrl(`<title>${rule}</title><style>${rule}</style><body style="margin:0">${RED_FRAME}</body>`));
      await expect(context.screen).toHaveTitle(rule);

      const image = inspectFile(await context.screen.screenshot());

      expect(image.red, rule).toBe(0);
      expect(image.at(100, 50), rule).toEqual([0, 0, 0]);
    }
  });

  it('withholds a screenshot when a password field appears or a masked element moves during capture', async () => {
    await using appearing = await smallWindow(`<body style="margin:0">${RED_FRAME}${onMasks("const field = document.createElement('input'); field.type = 'password'; document.body.append(field);")}</body>`);
    await appearing.app.open();

    await expect(appearing.screen.screenshot()).rejects.toThrow(/appeared while the screenshot was taken/);

    await using moving = await smallWindow(`<body style="margin:0">${RED_FRAME}${onMasks("document.querySelector('iframe').style.marginLeft = '60px';")}</body>`);
    await moving.app.open();

    await expect(moving.screen.screenshot()).rejects.toThrow(/moved while the screenshot was taken/);
  });

  it('masks each of several screenshots taken at once', async () => {
    await using context = await smallWindow('<body style="margin:0"><iframe style="border:0;width:300px;height:200px" srcdoc="<body style=margin:0;background:red>"></iframe></body>');
    await context.app.open();

    const shots = await Promise.all([1, 2, 3].map(() => context.screen.screenshot()));

    for (const shot of shots) {
      const image = inspectFile(shot);

      expect(image.red).toBe(0);
      expect(image.at(0, 0)).toEqual([0, 0, 0]);
    }
  });
});

describe('the part of the page captured', () => {
  it('captures the part of the page that a scrolled window shows, and captures the whole page without changing its scroll position, on a dense display', async () => {
    await using context = await pageApp(RED_THEN_GREEN, { width: 400, height: 300, scale: 2 });
    await context.app.open();
    const { screen } = context;

    expect(await screen.evaluate(() => devicePixelRatio)).toBe(2);

    await screen.evaluate(() => scrollTo(0, 2500));
    const size = await screen.evaluate(() => ({ viewport: innerWidth, page: document.documentElement.clientWidth, height: innerHeight }));
    const shown = inspectFile(await screen.screenshot());

    expect([shown.width, shown.height]).toEqual([size.viewport * 2, size.height * 2]);
    expect(shown.at(size.page, size.height)).toEqual([0, 128, 0]);

    const whole = inspectFile(await screen.screenshot({ fullPage: true }));

    expect([whole.width, whole.height]).toEqual([size.page * 2, 8000]);
    expect(whole.at(10, 20)).toEqual([255, 0, 0]);
    expect(whole.at(10, 7980)).toEqual([0, 128, 0]);
    expect(await screen.evaluate(() => scrollY)).toBe(2500);
  });

  it('shows the agent the part of the page a scrolled window shows, one image pixel per CSS pixel, on a dense display', async () => {
    const images: Uint8Array[] = [];
    const model = scriptedModel<ToolResultPart>(({ prompt }) => {
      const results = prompt.filter((message) => message.role === 'tool').flatMap((message) => (typeof message.content === 'string' ? [] : message.content));
      const [result] = results;

      if (result === undefined) {
        return toolCall('1', 'screenshot', {});
      }

      const value = result.output?.value ?? [];
      const files = (typeof value === 'string' ? [] : value).filter((part) => part.type === 'file');

      if (files.length === 0) {
        throw new Error(`the screenshot tool answered with no image: ${JSON.stringify(result.output)}`);
      }

      for (const file of files) {
        const data = file.data?.data;

        if (typeof data === 'string') {
          images.push(Buffer.from(data, 'base64'));
        }
      }

      return toolCall('2', 'complete_step', { status: 'passed', summary: 'Looked at the window.' });
    });

    await using context = await pageApp(RED_THEN_GREEN, { width: 400, height: 300, scale: 2 }, { agents: { default: { model } } });
    await context.app.open();

    await context.screen.evaluate(() => scrollTo(0, 2500));
    const size = await context.screen.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await context.agent.act('Look at the window');

    expect(images).toHaveLength(1);

    const [image] = images.map(inspect);

    expect([image?.width, image?.height]).toEqual([size.width, size.height]);
    expect(image?.at(Math.floor(size.width / 2), Math.floor(size.height / 2))).toEqual([0, 128, 0]);
  });

  it(SHOWN ? 'captures a window that the app showed and then hid, and another window that the app opens and hides later' : 'captures a window that the app never showed, and another window that the app opens hidden later', async () => {
    const page = (title: string, colour: string) => dataUrl(`<title>${title}</title><body style="margin:0;background:${colour}"></body>`);
    const showThenHide = `async (url) => {
      const window = new BrowserWindow({ show: ${SHOWN}, width: 400, height: 300 });
      await window.loadURL(url);
      await new Promise((resolve) => setTimeout(resolve, ${SHOWN_MS}));
      window.hide();
    }`;
    await using context = await launchApp(`app.whenReady().then(() => (${showThenHide})(${JSON.stringify(page('Green', 'rgb(0,128,0)'))}));`);
    await context.app.open();
    const visible = () => context.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.isVisible()));

    await expect.poll(visible, { timeout: 10_000 }).toEqual([false]);
    expect(inspectFile(await context.screen.screenshot()).at(0, 0)).toEqual([0, 128, 0]);

    await context.app.evaluate(async ({ BrowserWindow }, { url, shown, shownMs }) => {
      const window = new BrowserWindow({ show: shown, width: 400, height: 300 });
      await window.loadURL(url);
      await new Promise((resolve) => setTimeout(resolve, shownMs));
      window.hide();
    }, { url: page('Blue', 'rgb(0,0,255)'), shown: SHOWN, shownMs: SHOWN_MS });
    const blue = await context.waitForScreen({ title: 'Blue' });

    expect(await visible()).toEqual([false, false]);
    expect(inspectFile(await blue.screenshot()).at(0, 0)).toEqual([0, 0, 255]);
  });
});

describe('whole-page screenshots', () => {
  it('paints over a frame below the window in a whole-page screenshot', async () => {
    await using context = await pageApp(`<body style="margin:0;background:white"><div style="height:1100px"></div>${RED_FRAME}<div style="height:200px"></div></body>`, { width: 300, height: 200, scale: 1 });
    await context.app.open();

    const image = inspectFile(await context.screen.screenshot({ fullPage: true }));

    expect(image.height).toBeGreaterThan(1300);
    expect(image.red).toBe(0);
    expect(image.at(100, 1150)).toEqual([0, 0, 0]);
  });

  it('paints over password fields above, below, and fixed to a scrolled window in a whole-page screenshot', async () => {
    const fixed = '<input type="password" value="pinned" style="position:fixed;bottom:0;left:0;border:0;width:200px;height:30px;background:red">';
    await using context = await pageApp(`<body style="margin:0;background:white"><div style="height:100px"></div>${PASSWORD}<div style="height:900px"></div>${PASSWORD}<div style="height:300px"></div>${fixed}</body>`, { width: 300, height: 200, scale: 1 });
    await context.app.open();

    await context.screen.evaluate(() => scrollTo(0, 500));
    const image = inspectFile(await context.screen.screenshot({ fullPage: true }));

    expect(image.red).toBe(0);
    expect(image.at(100, 120)).toEqual([0, 0, 0]);
    expect(image.at(100, 1060)).toEqual([0, 0, 0]);
    expect(await context.screen.evaluate(() => scrollY)).toBe(500);
  });

  it('captures the whole page and a clip of it at the window\'s zoom', async () => {
    await using context = await pageApp(`<body style="margin:0;background:white"><div style="height:900px"></div>${PASSWORD}<div style="height:640px"></div></body>`, { width: 300, height: 200, scale: 1 });
    await context.app.open();

    await context.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1.5));
    await expect.poll(() => context.screen.evaluate(() => devicePixelRatio)).toBe(1.5);

    const whole = inspectFile(await context.screen.screenshot({ fullPage: true }));

    expect([whole.width, whole.height, whole.red]).toEqual([300, 2370, 0]);

    const clipped = inspectFile(await context.screen.screenshot({ fullPage: true, clip: { x: 0, y: 900, width: 100, height: 40 } }));

    expect([clipped.width, clipped.height, clipped.at(10, 10)]).toEqual([150, 60, [0, 0, 0]]);
  });

  it('refuses a whole-page screenshot taller than Electron can paint, while still capturing a clip of the page', async () => {
    await using context = await pageApp('<body style="margin:0;background:white"><div style="height:20000px"></div></body>', { width: 300, height: 200, scale: 1 });
    await context.app.open();

    await expect(context.screen.screenshot({ fullPage: true })).rejects.toThrow(/past the 16384 pixels/);

    const clipped = inspectFile(await context.screen.screenshot({ fullPage: true, clip: { x: 0, y: 18000, width: 100, height: 100 } }));

    expect([clipped.width, clipped.height]).toEqual([100, 100]);
  });

  it('crops a whole-page screenshot to a clip, and refuses a clip outside the page', async () => {
    await using context = await pageApp('<body style="margin:0;overflow-x:hidden"><div style="height:1000px;background:rgb(255,0,0)"></div><div style="height:1000px;background:rgb(0,128,0)"></div></body>', { width: 300, height: 200, scale: 1 });
    await context.app.open();

    const clipped = inspectFile(await context.screen.screenshot({ fullPage: true, clip: { x: 10, y: 1500, width: 50, height: 40 } }));

    expect([clipped.width, clipped.height, clipped.at(0, 0)]).toEqual([50, 40, [0, 128, 0]]);
    await expect(context.screen.screenshot({ fullPage: true, clip: { x: 0, y: 5000, width: 10, height: 10 } })).rejects.toThrow(/is outside the/);
  });
});
