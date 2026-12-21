import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

export interface PackageManifest {
  name: string;
  version?: string;
  private?: boolean;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

const WIDE_RANGE = /^>=(\d+)\.(\d+)\.(\d+) <(\d+)$/;

export function publicPackages(): { path: string; manifest: PackageManifest }[] {
  const packages: { path: string; manifest: PackageManifest }[] = [];
  const root = join(REPO_ROOT, 'packages');
  const dirs = readdirSync(root).flatMap((dir) => [join(root, dir), ...subdirectories(join(root, dir, 'npm'))]);
  for (const dir of dirs) {
    const path = join(dir, 'package.json');
    let manifest: Partial<PackageManifest>;
    try {
      manifest = JSON.parse(readFileSync(path, 'utf8')) as Partial<PackageManifest>;
    } catch {
      continue;
    }
    if (manifest.private === true || manifest.name === undefined) continue;
    packages.push({ path, manifest: manifest as PackageManifest });
  }
  return packages;
}

function subdirectories(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? [join(dir, entry.name)] : []));
  } catch {
    return [];
  }
}

export function widePeerRange(version: string): string {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (match === null) throw new Error(`version ${JSON.stringify(version)} is not semver`);
  const [, major, minor, patch] = match;
  return `>=${major}.${minor}.${patch} <${Number(major) + 1}`;
}

export function isWidePeerRange(range: string): boolean {
  const match = WIDE_RANGE.exec(range);
  return match !== null && Number(match[4]) === Number(match[1]) + 1;
}

export function wideRangeFloor(range: string): string | undefined {
  const match = WIDE_RANGE.exec(range);
  return match === null || Number(match[4]) !== Number(match[1]) + 1 ? undefined : `${match[1]}.${match[2]}.${match[3]}`;
}

export function siblingPeers(peers: Readonly<Record<string, string>> | undefined, siblings: ReadonlySet<string>): [name: string, range: string][] {
  return Object.entries(peers ?? {}).filter(([name]) => siblings.has(name));
}
