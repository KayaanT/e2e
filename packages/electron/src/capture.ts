import { ConfigurationError, TestError, type EngineScreenshotOptions, type EngineSnapshot, type ObservationPixels } from '@e2e-dev/core/engine';
import { emulateTouch, touchEmulationError, type DevTools } from './devtools.ts';
import { closedWindow } from './errors.ts';
import { placeMasks, removeMasks, type MaskState } from '@e2e-dev/dom';
import { pixelRatio, viewportSize } from './in-page/node-ops.ts';
import { inDocument, type WindowRead } from './locate.ts';
import type { PageTarget } from './page.ts';
import { MASKED_TAGS } from './snapshot.ts';
import type { AppWindow } from './windows.ts';

const MASKED_SELECTOR = ['input[type=password i]', ...MASKED_TAGS.map((tag) => tag.toLowerCase())].join(', ');

async function unmaskable(devtools: DevTools, window: AppWindow): Promise<number | undefined> {
  return (await devtools.snapshot(window.page))?.unmaskableCount();
}

const UNREAD = 'the window\'s document could not be read to check what its masks cover, so the screenshot is withheld';

type Region = EngineScreenshotOptions | undefined;

interface Shot {
  readonly image: Buffer;
  readonly logicalWidth?: number;
  readonly scroll?: { readonly x: number; readonly y: number };
}

type MaskedCapture = { readonly masked: number } & (Shot | { readonly withheld: string });

function outOfReach(count: number): string {
  const plural = count === 1 ? '' : 's';
  return `the window shows ${count} password field${plural} or nested document${plural} inside a closed shadow root, which no mask reaches, so the screenshot is withheld`;
}

function maskedCapture(devtools: DevTools, window: AppWindow, unmaskableBefore: number | undefined, scale: 'css' | 'device', region: Region): Promise<MaskedCapture> {
  const turn = (captures.get(window.page) ?? Promise.resolve()).then(() => captureUnderMasks(devtools, window, unmaskableBefore, scale, region));
  captures.set(window.page, turn.catch(() => undefined));
  return turn;
}

const captures = new WeakMap<PageTarget, Promise<unknown>>();

async function captureUnderMasks(devtools: DevTools, window: AppWindow, unmaskableBefore: number | undefined, scale: 'css' | 'device', region: Region): Promise<MaskedCapture> {
  const { page } = window;
  if (unmaskableBefore === undefined) return { masked: (await page.evaluate(removeMasks, MASKED_SELECTOR)).count, withheld: UNREAD };
  if (unmaskableBefore > 0) return { masked: (await page.evaluate(removeMasks, MASKED_SELECTOR)).count, withheld: outOfReach(unmaskableBefore) };
  const placed = await page.evaluate(placeMasks, MASKED_SELECTOR);
  const { count: masked } = placed;
  let shot: Shot;
  let after: MaskState | undefined;
  try {
    shot = region === undefined ? await captureViewport(window, scale) : await capturePage(window, scale, region);
  } finally {
    after = await page.evaluate(removeMasks, MASKED_SELECTOR).catch(() => undefined);
  }
  if (!placed.placed) return { masked, withheld: 'a mask did not cover the password field or nested document it was placed over, so the screenshot is withheld' };
  if (after?.placed !== true) return { masked, withheld: 'the masks did not last through the screenshot (the window loaded another document, or the page removed them), so the screenshot is withheld' };
  const unmaskableAfter = await unmaskable(devtools, window);
  if (unmaskableAfter === undefined) return { masked, withheld: UNREAD };
  if (unmaskableAfter > 0) return { masked, withheld: outOfReach(unmaskableAfter) };
  if (after.count > masked) {
    return { masked, withheld: 'a password field or nested document appeared while the screenshot was taken, after its masks were placed, so the screenshot is withheld' };
  }
  if (after.boxes !== placed.boxes) {
    return { masked, withheld: 'a password field or nested document moved while the screenshot was taken, out from under its mask, so the screenshot is withheld' };
  }
  return { masked, ...shot };
}

async function captureViewport(window: AppWindow, scale: 'css' | 'device'): Promise<Shot> {
  const { page } = window;
  let clip: { x: number; y: number; width: number; height: number; scale: number } | undefined;
  let logicalWidth: number | undefined;
  if (scale === 'css') {
    const [{ cssVisualViewport: scrolled }, { width, height }, ratio] = await Promise.all([page.session.send('Page.getLayoutMetrics'), page.evaluate(viewportSize), page.evaluate(pixelRatio)]);
    logicalWidth = width;
    if (ratio !== 1) clip = { x: scrolled.pageX, y: scrolled.pageY, width, height, scale: 1 / ratio };
  }
  const { data } = await page.captured(() => page.session.send('Page.captureScreenshot', { format: 'png', ...(clip === undefined ? {} : { clip }) }));
  return { image: Buffer.from(data, 'base64'), ...(logicalWidth === undefined ? {} : { logicalWidth }) };
}

async function capturePage(window: AppWindow, scale: 'css' | 'device', region: EngineScreenshotOptions): Promise<Shot> {
  const { page } = window;
  const [{ cssContentSize: content, cssVisualViewport: scrolled }, ratio] = await Promise.all([page.session.send('Page.getLayoutMetrics'), page.evaluate(pixelRatio)]);
  const whole = { x: 0, y: 0, width: Math.ceil(content.width), height: Math.ceil(content.height) };
  let kept = whole;
  if (region.clip !== undefined) {
    const inside = overlap(region.clip, whole);
    const { x, y, width, height } = region.clip;
    if (inside === undefined) throw new TestError('INVALID_ARGUMENT', `screenshot clip { x: ${x}, y: ${y}, width: ${width}, height: ${height} } is outside the ${whole.width}x${whole.height} page`);
    kept = inside;
  }
  const output = { width: kept.width * (scale === 'css' ? 1 : ratio), height: kept.height * (scale === 'css' ? 1 : ratio) };
  if (Math.max(output.width, output.height) > MAX_CAPTURE_PIXELS) {
    throw new ConfigurationError(
      'UNSUPPORTED_CAPABILITY',
      `a ${Math.ceil(output.width)}x${Math.ceil(output.height)} capture is past the ${MAX_CAPTURE_PIXELS} pixels on a side Electron paints in one screenshot; capture a clip of the page`,
    );
  }
  const zoom = scrolled.zoom ?? 1;
  const clip = { x: kept.x * zoom, y: kept.y * zoom, width: kept.width * zoom, height: kept.height * zoom, scale: scale === 'css' ? 1 / ratio : 1 };
  try {
    const { data } = await page.captured(() => page.session.send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: true }));
    return { image: Buffer.from(data, 'base64'), logicalWidth: kept.width, scroll: { x: scrolled.pageX, y: scrolled.pageY } };
  } finally {
    if (page.emulatesTouch && !page.isClosed()) {
      await emulateTouch(page.session).catch((cause: unknown) => {
        if (!closedWindow(cause) && !page.isClosed()) page.failTouchEmulation('window', touchEmulationError('window', cause));
      });
    }
  }
}

const MAX_CAPTURE_PIXELS = 16_384;

function overlap(
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): { x: number; y: number; width: number; height: number } | undefined {
  const x = Math.max(box.x, bounds.x);
  const y = Math.max(box.y, bounds.y);
  const width = Math.min(box.x + box.width, bounds.x + bounds.width) - x;
  const height = Math.min(box.y + box.height, bounds.y + bounds.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

export async function withPixels(
  devtools: DevTools,
  raw: WindowRead,
  snapshot: EngineSnapshot,
  { fullPage = false, scale = 'css' }: { readonly fullPage?: boolean; readonly scale?: 'css' | 'device' } = {},
): Promise<EngineSnapshot> {
  const capture = await inDocument(raw.window, raw.generation, async () => maskedCapture(devtools, raw.window, await unmaskable(devtools, raw.window), scale, fullPage ? { fullPage: true } : undefined));
  if ('withheld' in capture) return { ...snapshot, maskedRegionCount: capture.masked };
  const pixels: ObservationPixels = {
    data: new Uint8Array(capture.image),
    mediaType: 'image/png',
    ...(capture.logicalWidth === undefined ? {} : { logicalWidth: capture.logicalWidth }),
    ...(capture.scroll === undefined ? {} : { scroll: capture.scroll }),
  };
  return { ...snapshot, pixels, maskedRegionCount: capture.masked };
}

export async function screenshotBytes(devtools: DevTools, window: AppWindow, refused: () => string | undefined, region?: Region): Promise<Uint8Array<ArrayBuffer>> {
  const before = refused();
  if (before !== undefined) throw new ConfigurationError('POLICY_DENIED', before);
  const generation = window.page.generation;
  const capture = await maskedCapture(devtools, window, await unmaskable(devtools, window), 'device', region);
  if ('withheld' in capture) throw new ConfigurationError('POLICY_DENIED', capture.withheld);
  if (window.page.generation !== generation) throw new ConfigurationError('POLICY_DENIED', 'the window loaded another document while the screenshot was taken, so the screenshot is withheld');
  const after = refused();
  if (after !== undefined) throw new ConfigurationError('POLICY_DENIED', after);
  return new Uint8Array(capture.image);
}
