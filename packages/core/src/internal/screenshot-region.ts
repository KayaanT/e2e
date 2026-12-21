import { readFileSync, writeFileSync } from 'node:fs';
import { describeValue } from '../config/validate.ts';
import { ConfigurationError, isE2EError, TestError } from './errors.ts';
import { clipBox, cropPng, type ImageBox } from './image.ts';
import { isPlainObject, rejectUnknownOptions } from './options.ts';
import { readPngSize } from './png.ts';

const CLIP_KEYS = ['x', 'y', 'width', 'height'] as const;

export interface ScreenshotRegion {
  readonly fullPage: boolean;
  readonly clip: ImageBox | undefined;
}

export function parseScreenshotRegion(api: string, options: { readonly fullPage?: unknown; readonly clip?: unknown } | undefined): ScreenshotRegion {
  return { fullPage: parseFullPage(api, options?.fullPage), clip: parseClip(api, options?.clip) };
}

export function clipOutsideViewport(api: string, clip: ImageBox, viewport: { readonly width: number; readonly height: number }): TestError {
  return new TestError(
    'INVALID_ARGUMENT',
    `${api} clip ${describeClip(clip)} is outside the ${viewport.width}x${viewport.height} viewport; measure it from the viewport's top-left corner, or pass fullPage to measure it from the page's`,
  );
}

function parseFullPage(api: string, value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new TestError('INVALID_ARGUMENT', `${api} option fullPage must be a boolean, got ${describeValue(value)}`);
  return value;
}

function parseClip(api: string, value: unknown): ImageBox | undefined {
  if (value === undefined) return undefined;
  const shape = `${api} option clip must be { x, y, width, height } in CSS pixels, with a width and height above 0`;
  if (!isPlainObject(value)) throw new TestError('INVALID_ARGUMENT', `${shape}, got ${describeValue(value)}`);
  rejectUnknownOptions(`${api} option clip`, value, CLIP_KEYS);
  const { x, y, width, height } = value;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height)) {
    throw new TestError('INVALID_ARGUMENT', shape);
  }
  if (width <= 0 || height <= 0) throw new TestError('INVALID_ARGUMENT', `${shape}, got ${width}x${height}`);
  return { x, y, width, height };
}

export function describeClip(clip: ImageBox): string {
  return `{ x: ${clip.x}, y: ${clip.y}, width: ${clip.width}, height: ${clip.height} }`;
}

export async function cutScreenshotFile(file: string, viewportWidth: number, box: ImageBox, api: string, signal: AbortSignal): Promise<boolean> {
  const bytes = readFileSync(file);
  const size = readPngSize(bytes);
  if (size === undefined) {
    throw new ConfigurationError('UNSUPPORTED_CAPABILITY', `${api} cuts a PNG of the viewport, and this engine's screenshot could not be read as one`);
  }
  const scale = size.width / viewportWidth;
  const kept = clipBox(size, { x: box.x * scale, y: box.y * scale, width: box.width * scale, height: box.height * scale });
  if (kept === undefined) return false;
  let png: Uint8Array;
  try {
    png = await cropPng(bytes, kept);
  } catch (cause) {
    if (isE2EError(cause)) throw cause;
    throw new ConfigurationError('UNSUPPORTED_CAPABILITY', `${api} cuts a PNG of the viewport, and this engine's screenshot could not be read as one`, { cause });
  }
  signal.throwIfAborted();
  writeFileSync(file, png);
  return true;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
