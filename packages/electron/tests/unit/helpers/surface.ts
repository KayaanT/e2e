import type { EngineCall } from '@e2e-dev/core/engine';
import { onTestFinished } from 'vitest';
import { resolveOptions, type ElectronOptions } from '../../../src/options.ts';
import { ElectronSurface, type SurfaceSetup } from '../../../src/surface.ts';

export function testSurface(setup: Partial<SurfaceSetup> = {}, options: ElectronOptions = {}): ElectronSurface {
  const surface = new ElectronSurface(resolveOptions(options), { projectRoot: process.cwd(), app: {}, executable: '/bin/electron', env: {}, ...setup });
  onTestFinished(() => surface.dispose({ signal: new AbortController().signal }));
  return surface;
}

export function call(timeoutMs = 1_000, signal = new AbortController().signal, screenId?: string): EngineCall {
  return { signal, timeoutMs, origin: 'test', ...(screenId === undefined ? {} : { screenId }) };
}
