import { realpathSync } from 'node:fs';

const realPaths = new Map<string, string>();

export function realPath(file: string): string {
  const known = realPaths.get(file);
  if (known !== undefined) return known;
  try {
    const real = realpathSync.native(file);
    realPaths.set(file, real);
    return real;
  } catch {
    return file;
  }
}
