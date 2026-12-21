import type { ScreenPixels } from '../engine/surface.ts';
import { resizePng } from '../internal/image.ts';

const MAX_SCREENSHOT_LONG_SIDE = 768;

export async function sizeForModel<P extends ScreenPixels>(pixels: P): Promise<P> {
  return downscalePixels(pixels, MAX_SCREENSHOT_LONG_SIDE);
}

export async function downscalePixels<P extends ScreenPixels>(pixels: P, maxLongSide: number): Promise<P> {
  const longSide = Math.max(pixels.width, pixels.height);
  if (longSide <= maxLongSide || maxLongSide <= 0) return pixels;
  const factor = maxLongSide / longSide;
  const width = Math.max(1, Math.round(pixels.width * factor));
  const height = Math.max(1, Math.round(pixels.height * factor));
  const data = await resizePng(pixels.data, { width, height });
  if (data === undefined) return pixels;
  return { ...pixels, data, width, height, scale: pixels.scale * (width / pixels.width) };
}
