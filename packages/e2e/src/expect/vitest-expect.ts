import { createRequire } from 'node:module';
import type * as VitestExpect from '@vitest/expect';

const ownRequire = createRequire(import.meta.url);
let cached: typeof VitestExpect | undefined;

export async function preloadVitestExpectIfNeeded(): Promise<void> {
  if (cached === undefined && process.features.require_module === false) {
    cached = await import('@vitest/expect');
  }
}

export function vitestExpect(): typeof VitestExpect {
  cached ??= ownRequire('@vitest/expect') as typeof VitestExpect;
  return cached;
}
