import type { LocatorExpression } from '@e2e-dev/core/lib/engine/surface';
import { ConfigurationError, isE2EError } from '@e2e-dev/core/lib/internal/errors';
import { clipBox, cropImage, cropPngToRgba, decodePng, decodePngResized, paintBoxes, type ImageBox, type ImageSize, type RgbaImage } from '@e2e-dev/core/lib/internal/image';
import { clipOutsideViewport, describeClip, type ScreenshotRegion } from '@e2e-dev/core/lib/internal/screenshot-region';
import type { ReadWindow } from '@e2e-dev/core/lib/internal/time';
import { isNodeVisible } from '@e2e-dev/core/lib/locator/engine';
import { describeExpression } from '@e2e-dev/core/lib/locator/expression';
import type { ScreenContext } from '@e2e-dev/core/lib/locator/screen';
import type { ScreenshotScale } from '@e2e-dev/core/lib/types';
import type { ScreenshotTarget } from './screenshot-call.ts';

export interface CaptureRequest {
  readonly api: string;
  readonly target: ScreenshotTarget;
  readonly scale: ScreenshotScale;
  readonly masks: readonly LocatorExpression[];
  readonly maskColor: readonly [number, number, number];
}

export interface CapturedImage {
  readonly png?: Uint8Array;
  rgba(): Promise<RgbaImage>;
}

export type Capture = { readonly image: CapturedImage } | { readonly missing: string };

function decodedImage(image: RgbaImage): CapturedImage {
  const resolved = Promise.resolve(image);
  return { rgba: () => resolved };
}

function rawPngImage(png: Uint8Array): CapturedImage {
  let decoded: Promise<RgbaImage> | undefined;
  return { png, rgba: () => (decoded ??= decodePng(png)) };
}

interface Cut {
  readonly fullPage: boolean;
  readonly keep: Keep | undefined;
}

interface Keep {
  readonly box: ImageBox;
  outside(size: ImageSize): Capture;
}

export function screenshotCapturer(context: ScreenContext, request: CaptureRequest, reads: ReadWindow): () => Promise<Capture> {
  const state = { scrolled: !context.engine.session.actions.has('scrollIntoView') };
  return () => captureOnce(context, request, reads, state);
}

async function captureOnce(context: ScreenContext, request: CaptureRequest, reads: ReadWindow, state: { scrolled: boolean }): Promise<Capture> {
  const { engine } = context;
  const { target } = request;
  const cut = target.kind === 'locator' ? await matchCut(context, target.expression, reads, state) : regionCut(request.api, target.region);
  if ('missing' in cut) return cut;
  const observation = await reads.read((timeoutMs) => engine.session.observe(engine.readOperation(timeoutMs), {
    pixels: true,
    comparable: true,
    ...(cut.fullPage ? { fullPage: true } : {}),
    ...(request.scale === 'device' ? { scale: 'device' as const } : {}),
  }));
  if (observation.kind === 'semantic' && observation.pixelsWithheld !== undefined) {
    throw new ConfigurationError('POLICY_DENIED', `${request.api} could not prove every secure field on screen was masked, so the screenshot is not kept`);
  }
  const { pixels } = observation;
  if (pixels === undefined) return { missing: 'the engine returned no screenshot' };
  const masked: ImageBox[] = [];
  for (const mask of request.masks) {
    for (const node of await engine.readAllNow(mask, reads)) {
      if (isNodeVisible(node) && node.rect !== undefined) masked.push(node.rect);
    }
  }
  const pixelScale = pixels.scale > 0 ? pixels.scale : 1;
  const native = request.scale === 'device' || pixelScale === 1;
  if (native && cut.keep === undefined && request.masks.length === 0) {
    return { image: rawPngImage(pixels.data) };
  }
  const boxScale = request.scale === 'device' ? pixelScale : 1;
  const scroll = pixels.scroll ?? { x: 0, y: 0 };
  let image: RgbaImage;
  let corner = { x: 0, y: 0 };
  if (native) {
    if (cut.keep !== undefined) {
      const kept = clipBox(pixels, boxScale === 1 ? cut.keep.box : scaleBox(cut.keep.box, boxScale));
      if (kept === undefined) return cut.keep.outside(logicalSize(pixels, pixelScale));
      image = await cropPngToRgba(pixels.data, kept);
      corner = kept;
    } else {
      image = await decodePng(pixels.data);
    }
  } else {
    image = await decodePngResized(
      pixels.data,
      (raw) => logicalSize(raw, pixelScale),
      pixels,
    );
    if (cut.keep !== undefined) {
      const kept = clipBox(image, cut.keep.box);
      if (kept === undefined) return cut.keep.outside(image);
      image = cropImage(image, kept);
      corner = kept;
    }
  }
  if (request.masks.length === 0) return { image: decodedImage(image) };
  const boxes = masked.map((rect) => ({
    x: (rect.x + scroll.x) * boxScale - corner.x,
    y: (rect.y + scroll.y) * boxScale - corner.y,
    width: rect.width * boxScale,
    height: rect.height * boxScale,
  }));
  return { image: decodedImage(paintBoxes(image, boxes, request.maskColor)) };
}

function scaleBox(box: ImageBox, factor: number): ImageBox {
  return { x: box.x * factor, y: box.y * factor, width: box.width * factor, height: box.height * factor };
}

function logicalSize(size: ImageSize, scale: number): ImageSize {
  return scale === 1
    ? size
    : { width: Math.max(1, Math.round(size.width / scale)), height: Math.max(1, Math.round(size.height / scale)) };
}

function regionCut(api: string, { fullPage, clip }: ScreenshotRegion): Cut {
  if (clip === undefined) return { fullPage, keep: undefined };
  return {
    fullPage,
    keep: {
      box: clip,
      outside: (image) => {
        if (!fullPage) throw clipOutsideViewport(api, clip, image);
        return { missing: `clip ${describeClip(clip)} is outside the ${image.width}x${image.height} page` };
      },
    },
  };
}

async function matchCut(context: ScreenContext, expression: LocatorExpression, reads: ReadWindow, state: { scrolled: boolean }): Promise<Cut | { readonly missing: string }> {
  const { engine } = context;
  const shown = describeExpression(expression);
  let { node } = await engine.tryRead(expression, reads);
  if (node !== null && !state.scrolled) {
    try {
      await engine.performUntil(expression, { kind: 'scrollIntoView' }, reads.deadline);
    } catch (cause) {
      if (!isE2EError(cause) || cause.code !== 'LOCATOR_NOT_FOUND') throw cause;
    }
    state.scrolled = true;
    ({ node } = await engine.tryRead(expression, reads));
  }
  if (node === null) return { missing: `no node matches ${shown}` };
  if (!isNodeVisible(node) || node.rect === undefined) return { missing: `${shown} is not visible` };
  return { fullPage: false, keep: { box: node.rect, outside: () => ({ missing: `${shown} is outside the viewport` }) } };
}
