import { createRequire } from 'node:module';

export function packageVersion(fromUrl: string, specifier: string, fallback: string): string {
  try {
    return (createRequire(fromUrl)(specifier) as { version: string }).version;
  } catch {
    return fallback;
  }
}

export function readJson(fromUrl: string, specifier: string): unknown {
  try {
    return createRequire(fromUrl)(specifier) as unknown;
  } catch {
    return undefined;
  }
}
