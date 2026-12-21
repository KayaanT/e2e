import { createRequire } from 'node:module';
import type * as AnyfilesImage from '@swc/anyfiles-image';
import { InfrastructureError } from './errors.ts';

const ownRequire = createRequire(import.meta.url);

export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface ImageBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

let addon: typeof AnyfilesImage | undefined;

function codec(): typeof AnyfilesImage {
  if (addon !== undefined) return addon;
  try {
    addon = ownRequire('@swc/anyfiles-image') as typeof AnyfilesImage;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    const platform = `${process.platform}-${process.arch}`;
    const fix = message.includes('Cannot find native binding')
      ? `its native binding for ${platform} (@swc/anyfiles-image-${platform}*) is not installed. npm skips it with --omit=optional, or when package-lock.json was written on another platform (npm/cli#4828): install again without --omit=optional, or delete package-lock.json and node_modules and run npm install. The package has no binding for Linux on ppc64, s390x, or riscv64`
      : `it could not be loaded (${message.split('\n', 1)[0]})`;
    throw new InfrastructureError('IMAGE_CODEC_UNAVAILABLE', `e2e reads and writes screenshots with @swc/anyfiles-image, and ${fix}`, { cause });
  }
  return addon;
}

export function requireImageCodec(): void {
  codec();
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && Buffer.compare(a, b) === 0;
}

const PNG_INPUT = { formats: ['png'], orientation: 'ignore' } as const;

export async function decodePng(bytes: Uint8Array): Promise<RgbaImage> {
  const { width, height, data } = await codec().decode(bytes, PNG_INPUT);
  return { width, height, data: plain(data) };
}

export async function encodePng(image: RgbaImage): Promise<Uint8Array> {
  if (image.data.length !== image.width * image.height * 4) {
    throw new Error(`a ${image.width}x${image.height} image is ${image.width * image.height * 4} bytes of RGBA, not ${image.data.length}`);
  }
  return plain(await codec().encode(image, { format: 'png', filter: 'adaptive' }));
}

function plain(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

export async function decodePngResized(bytes: Uint8Array, size: (stored: ImageSize) => ImageSize, knownSize?: ImageSize): Promise<RgbaImage> {
  const loaded = codec();
  const stored = knownSize ?? await loaded.readImageInfo(bytes, { formats: ['png'] });
  const { width, height } = size(stored);
  if (width === stored.width && height === stored.height) return await decodePng(bytes);
  const resized = await loaded.resize(bytes, { width, height, filter: 'box', decode: PNG_INPUT });
  return { width: resized.width, height: resized.height, data: plain(resized.data) };
}

export async function cropPngToRgba(bytes: Uint8Array, box: ImageBox): Promise<RgbaImage> {
  const cropped = await codec().crop(bytes, box, { decode: PNG_INPUT });
  return { width: cropped.width, height: cropped.height, data: plain(cropped.data) };
}

export async function cropPng(bytes: Uint8Array, box: ImageBox): Promise<Uint8Array> {
  return plain(await codec().crop(bytes, box, { decode: PNG_INPUT, output: { format: 'png', filter: 'adaptive' } }));
}

export async function resizePng(bytes: Uint8Array, size: ImageSize): Promise<Uint8Array | undefined> {
  try {
    return plain(await codec().resize(bytes, { ...size, filter: 'box', decode: PNG_INPUT, output: { format: 'png', filter: 'adaptive' } }));
  } catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && UNDECODABLE.has(cause.code)) return undefined;
    throw cause;
  }
}

const UNDECODABLE: ReadonlySet<unknown> = new Set(['ERR_UNSUPPORTED_FORMAT', 'ERR_IMAGE_DECODE']);

export function clipBox(image: Pick<RgbaImage, 'width' | 'height'>, box: ImageBox): ImageBox | undefined {
  const x0 = Math.max(0, Math.round(box.x));
  const y0 = Math.max(0, Math.round(box.y));
  const x1 = Math.min(image.width, Math.round(box.x + box.width));
  const y1 = Math.min(image.height, Math.round(box.y + box.height));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : undefined;
}

export function cropImage(image: RgbaImage, box: ImageBox): RgbaImage {
  const data = new Uint8Array(box.width * box.height * 4);
  for (let row = 0; row < box.height; row += 1) {
    const from = ((box.y + row) * image.width + box.x) * 4;
    data.set(image.data.subarray(from, from + box.width * 4), row * box.width * 4);
  }
  return { width: box.width, height: box.height, data };
}

export function paintBoxes(image: RgbaImage, boxes: readonly ImageBox[], color: readonly [number, number, number]): RgbaImage {
  for (const box of boxes) {
    const clipped = clipBox(image, box);
    if (clipped === undefined) continue;
    const row = new Uint8Array(clipped.width * 4).fill(255);
    for (let at = 0; at < row.length; at += 4) row.set(color, at);
    for (let y = clipped.y; y < clipped.y + clipped.height; y += 1) image.data.set(row, (y * image.width + clipped.x) * 4);
  }
  return image;
}

/** How far two images may differ and still match. */
export interface ImageTolerance {
  /** Per-pixel color distance, 0 to 1, below which two pixels are the same. */
  readonly threshold: number;
  readonly maxDiffPixels: number | undefined;
  readonly maxDiffPixelRatio: number | undefined;
}

export type ImageComparison =
  | { readonly kind: 'match'; readonly diffPixels: number }
  | { readonly kind: 'size'; readonly expected: ImageBox; readonly actual: ImageBox }
  | { readonly kind: 'pixels'; readonly diffPixels: number; readonly ratio: number };

export async function compareImages(expected: RgbaImage, actual: RgbaImage, tolerance: ImageTolerance): Promise<ImageComparison> {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    return {
      kind: 'size',
      expected: { x: 0, y: 0, width: expected.width, height: expected.height },
      actual: { x: 0, y: 0, width: actual.width, height: actual.height },
    };
  }
  const { width, height } = expected;
  const { diffPixels } = await codec().compareImages(expected, actual, { algorithm: 'pixelmatch8', threshold: tolerance.threshold });
  const total = width * height;
  const byRatio = tolerance.maxDiffPixelRatio === undefined ? undefined : total * tolerance.maxDiffPixelRatio;
  const allowed =
    tolerance.maxDiffPixels !== undefined && byRatio !== undefined
      ? Math.min(tolerance.maxDiffPixels, byRatio)
      : (tolerance.maxDiffPixels ?? byRatio ?? 0);
  if (diffPixels <= allowed) return { kind: 'match', diffPixels };
  return { kind: 'pixels', diffPixels, ratio: total === 0 ? 0 : diffPixels / total };
}

export async function diffPng(expected: RgbaImage, actual: RgbaImage, threshold: number): Promise<Uint8Array> {
  const result = await codec().compareImages(expected, actual, {
    algorithm: 'pixelmatch8',
    threshold,
    diff: { format: 'png', filter: 'adaptive' },
  });
  return plain(result.diffEncoded);
}
