import { readFileSync } from 'node:fs';
import path from 'node:path';

export function installedPackage(dir: string, name: string): { dir: string; version: string } | undefined {
  for (let current = dir; ; current = path.dirname(current)) {
    const packageDir = path.join(current, 'node_modules', name);
    try {
      const manifest: unknown = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
      const version = typeof manifest === 'object' && manifest !== null && 'version' in manifest ? manifest.version : undefined;
      if (typeof version === 'string') return { dir: packageDir, version };
    } catch {
    }
    if (path.dirname(current) === current) return undefined;
  }
}
