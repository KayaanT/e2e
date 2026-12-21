import { FIRST_SCREEN } from '../engine/contract.ts';
import type { LocatorEngine } from '../locator/engine.ts';
import type { ScreenScreenshotOptions, Screen, ScreenLifecycleMember } from '../types.ts';
import type { AppLifecycle } from './app.ts';

export function screenLifecycle(build: () => AppLifecycle): Pick<Screen, ScreenLifecycleMember> {
  const lifecycle = lazily(build);
  return {
    screenshot: (labelOrOptions?: string | ScreenScreenshotOptions, options?: ScreenScreenshotOptions) => lifecycle().screenshot(labelOrOptions, options),
    startRecording: (options) => lifecycle().startRecording(options),
    stopRecording: () => lifecycle().stopRecording(),
    navigate: (url, options) => lifecycle().navigate(url, options),
    back: (options) => lifecycle().back(options),
  };
}

export function pinnedEngine(engine: LocatorEngine): LocatorEngine {
  return engine.session.windows.addressable ? engine.onScreen(FIRST_SCREEN) : engine;
}

export function lazily<T>(build: () => T): () => T {
  let built: { value: T } | undefined;
  return () => (built ??= { value: build() }).value;
}
