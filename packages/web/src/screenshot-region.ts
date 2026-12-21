import type { PageScreenshotOptions } from 'playwright-core';
import { TestError, type EngineScreenshotOptions } from '@e2e-dev/core/engine';

const CLIP_OUTSIDE = 'Clipped area is either empty or outside';

export function regionOptions(options: EngineScreenshotOptions): Pick<PageScreenshotOptions, 'fullPage' | 'clip'> {
  if (options.fullPage !== true && options.clip === undefined) return {};
  return { fullPage: true, ...(options.clip === undefined ? {} : { clip: { ...options.clip } }) };
}

export function clipOutsidePage(cause: unknown, options: EngineScreenshotOptions): TestError | undefined {
  const clip = options.clip;
  if (clip === undefined || !(cause instanceof Error) || !cause.message.includes(CLIP_OUTSIDE)) return undefined;
  return new TestError('INVALID_ARGUMENT', `screenshot clip { x: ${clip.x}, y: ${clip.y}, width: ${clip.width}, height: ${clip.height} } is outside the page`, { cause });
}
