import { mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = fileURLToPath(new URL('../../', import.meta.url));

export function linkWorkspacePackages(dir: string, ...names: readonly string[]): void {
  for (const name of names) {
    const target = path.join(dir, 'node_modules', ...(name === 'e2e' ? [name] : ['@e2e-dev', name]));
    mkdirSync(path.dirname(target), { recursive: true });
    symlinkSync(path.resolve(PACKAGE_ROOT, '..', name), target, 'junction');
  }
}

export function linkPackageModules(dir: string, ...names: readonly string[]): void {
  for (const name of names) {
    const target = path.join(dir, 'node_modules', name);
    mkdirSync(path.dirname(target), { recursive: true });
    symlinkSync(path.join(PACKAGE_ROOT, 'node_modules', name), target, 'junction');
  }
}
