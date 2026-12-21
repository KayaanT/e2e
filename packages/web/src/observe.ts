import type { Locator, Page } from 'playwright-core';
import type { ObservationPixels, EngineCall, ScreenshotScale } from '@e2e-dev/core/engine';
import { CaptureScope } from './capture-scope.ts';
import { CLOSED_SHADOW_SELECTOR_ENGINE } from './closed-shadow.ts';
import { readableFrames } from './frame-document.ts';
import { SECURE_FIELD_SELECTOR } from '@e2e-dev/dom';
import { withHiddenCaret } from './screenshot-caret.ts';

const PIXEL_CAPTURE_TIMEOUT_MS = 10_000;

const MASK_COLOR = '#000000';

export async function secureFieldMasks(page: Page): Promise<Locator[]> {
  return (await readableFrames(page.frames()))
    .flatMap((frame) => [
      frame.locator(SECURE_FIELD_SELECTOR),
      frame.locator(`${CLOSED_SHADOW_SELECTOR_ENGINE}=${SECURE_FIELD_SELECTOR}`),
    ]);
}

export function maskOptions(masks: readonly Locator[]): Partial<{ mask: Locator[]; maskColor: string }> {
  return masks.length === 0 ? {} : { mask: [...masks], maskColor: MASK_COLOR };
}

function pageScroll(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
}

async function pageGeometry(page: Page, dpr: number | undefined): Promise<{ x: number; y: number; dpr: number }> {
  if (dpr !== undefined) return { ...(await pageScroll(page)), dpr };
  return page.evaluate(() => ({
    x: window.scrollX,
    y: window.scrollY,
    dpr: Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1,
  }));
}

export interface PixelCapture {
  readonly pixels: ObservationPixels;
  readonly maskedRegionCount: number;
  readonly maskingProven: boolean;
}

export async function capturePixels(
  page: Page,
  operation: EngineCall,
  {
    fullPage = false,
    scale = 'css',
    deviceScaleFactor,
  }: { readonly fullPage?: boolean; readonly scale?: ScreenshotScale; readonly deviceScaleFactor?: number | undefined } = {},
): Promise<PixelCapture> {
  const deadline = Date.now() + operation.timeoutMs;
  const scope = new CaptureScope(deadline, operation.signal);
  return scope.run(async () => {
    const masks = await scope.read(() => secureFieldMasks(page));
    const counts = await scope.read(() => Promise.allSettled(masks.map((mask) => mask.count())));
    const dpr = scale === 'device' ? deviceScaleFactor : 1;
    const fullPageState = fullPage ? await scope.read(() => pageGeometry(page, dpr)) : undefined;
    const image = await scope.read(() => withHiddenCaret(page, () => page.screenshot({
      type: 'png',
      scale,
      animations: 'disabled',
      caret: 'initial',
      ...(fullPage ? { fullPage: true } : {}),
      timeout: Math.max(1, Math.min(deadline - Date.now(), PIXEL_CAPTURE_TIMEOUT_MS)),
      ...maskOptions(masks),
    })));
    return {
      pixels: {
        data: new Uint8Array(image),
        mediaType: 'image/png',
        ...(fullPageState === undefined ? {} : { scale: fullPageState.dpr, scroll: { x: fullPageState.x, y: fullPageState.y } }),
      },
      maskedRegionCount: counts.reduce((total, count) => total + (count.status === 'fulfilled' ? count.value : 0), 0),
      maskingProven: masks.length > 0 && counts.every((count) => count.status === 'fulfilled'),
    };
  });
}
