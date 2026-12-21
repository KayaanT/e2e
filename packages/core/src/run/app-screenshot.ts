import { rmSync } from 'node:fs';
import { describeValue } from '../config/validate.ts';
import { TestError } from '../internal/errors.ts';
import type { ImageBox } from '../internal/image.ts';
import { isPlainObject, rejectUnknownOptions } from '../internal/options.ts';
import { clipOutsideViewport, cutScreenshotFile, describeClip, parseScreenshotRegion, type ScreenshotRegion } from '../internal/screenshot-region.ts';
import type { LocatorEngine } from '../locator/engine.ts';
import { artifactFile, requireScreenshot } from './artifacts.ts';

export interface AppScreenshotCall {
  readonly label: string | undefined;
  readonly region: ScreenshotRegion;
}

const API = 'screen.screenshot()';
const OPTION_KEYS = ['fullPage', 'clip'] as const;

export function parseAppScreenshotCall(labelOrOptions: unknown, maybeOptions: unknown): AppScreenshotCall {
  const label = typeof labelOrOptions === 'string' ? labelOrOptions : undefined;
  if (label === undefined && labelOrOptions !== undefined && maybeOptions !== undefined) {
    throw new TestError('INVALID_ARGUMENT', `${API} takes its options once: as the first argument, or after a label`);
  }
  const given = label === undefined && labelOrOptions !== undefined ? labelOrOptions : maybeOptions;
  let options: Record<string, unknown> | undefined;
  if (given !== undefined) {
    if (!isPlainObject(given)) throw new TestError('INVALID_ARGUMENT', `${API} takes a label for the file's name, options, or both, got ${describeValue(given)}`);
    options = given;
  }
  rejectUnknownOptions(API, options, OPTION_KEYS);
  return { label, region: parseScreenshotRegion(API, options) };
}

export function describeAppScreenshot({ label, region }: AppScreenshotCall): string {
  const parts = [
    ...(label === undefined ? [] : [label]),
    ...(region.fullPage ? ['full page'] : []),
    ...(region.clip === undefined ? [] : [`clip ${describeClip(region.clip)}`]),
  ];
  return parts.join(', ');
}

export async function captureAppScreenshot(engine: LocatorEngine, artifactsDir: string, { label, region }: AppScreenshotCall): Promise<string> {
  const { fullPage, clip } = region;
  const screenshot = requireScreenshot(engine.session.artifacts, API);
  if (fullPage) return screenshot(label, engine.operation(), { fullPage: true, ...(clip === undefined ? {} : { clip }) });
  if (clip === undefined) return screenshot(label, engine.operation());
  const viewport = await engine.viewport(engine.deadline());
  if (!overlapsViewport(clip, viewport)) throw clipOutsideViewport(API, clip, viewport);
  const relative = await screenshot(label, engine.operation());
  const file = artifactFile(artifactsDir, relative);
  let kept = false;
  try {
    if (!(await cutScreenshotFile(file, viewport.width, clip, `${API} with a clip`, engine.signal))) {
      throw new TestError('INVALID_ARGUMENT', `${API} clip ${describeClip(clip)} covers less than one pixel of the screenshot; give it a larger width and height`);
    }
    kept = true;
    return relative;
  } finally {
    if (!kept) rmSync(file, { force: true });
  }
}

function overlapsViewport(clip: ImageBox, size: { readonly width: number; readonly height: number }): boolean {
  return clip.x < size.width && clip.y < size.height && clip.x + clip.width > 0 && clip.y + clip.height > 0;
}
