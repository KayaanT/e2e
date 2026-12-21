import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { compareCodePoints } from '@e2e-dev/core/lib/internal/globs';
import { isPlainObject } from '@e2e-dev/core/lib/internal/options';

const dependencyBlock = z.record(z.string(), z.string()).optional();
const packageSchema = z.looseObject({
  dependencies: dependencyBlock,
  devDependencies: dependencyBlock,
  peerDependencies: dependencyBlock,
  optionalDependencies: dependencyBlock,
  packageManager: z.string().optional(),
  scripts: z.record(z.string(), z.string()).optional(),
});
export type PackageManifest = z.infer<typeof packageSchema>;

export function readPackage(cwd: string) {
  const manifestPath = path.join(cwd, 'package.json');
  const original = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : undefined;
  const manifest = packageSchema.parse(original === undefined ? { private: true, type: 'module' } : JSON.parse(original));
  return { original, manifest };
}

export function describeManifestError(cause: unknown): string {
  if (cause instanceof z.ZodError) {
    return cause.issues
      .map((issue) => `${issue.path.length === 0 ? 'package.json' : issue.path.join('.')}: ${issue.message}`)
      .join('; ');
  }
  return cause instanceof Error ? cause.message : String(cause);
}

export function declaredSpec(manifest: PackageManifest, name: string): string | undefined {
  return [manifest.dependencies, manifest.devDependencies, manifest.peerDependencies, manifest.optionalDependencies]
    .map((block) => block?.[name])
    .find((spec) => spec !== undefined);
}

export function declaresDependency(manifest: PackageManifest, name: string): boolean {
  return declaredSpec(manifest, name) !== undefined;
}

export function addDependencies(manifest: PackageManifest, dependencies: Readonly<Record<string, string>>) {
  const additions = Object.entries(dependencies).filter(([name]) => !declaresDependency(manifest, name));
  if (additions.length === 0) return { manifest, additions };
  return {
    manifest: { ...manifest, devDependencies: { ...manifest.devDependencies, ...Object.fromEntries(additions) } },
    additions,
  };
}

export function addScripts(manifest: PackageManifest, scripts: Readonly<Record<string, string>>) {
  const additions = Object.entries(scripts).filter(([name]) => manifest.scripts?.[name] === undefined);
  if (additions.length === 0) return { manifest, additions };
  return {
    manifest: { ...manifest, scripts: { ...manifest.scripts, ...Object.fromEntries(additions) } },
    additions,
  };
}

export function serializePackage(manifest: PackageManifest, original: string | undefined): string {
  const indent = original?.match(/\n([\t ]+)"/)?.[1] ?? '  ';
  const newline = original?.includes('\r\n') ? '\r\n' : '\n';
  const parsed: unknown = original === undefined ? undefined : JSON.parse(original);
  const written = isPlainObject(parsed) ? inOriginalOrder(manifest, parsed) : manifest;
  return `${JSON.stringify(written, null, indent).replaceAll('\n', newline)}${newline}`;
}

function inOriginalOrder(manifest: PackageManifest, original: Record<string, unknown>): Record<string, unknown> {
  const ordered = ordering(manifest, original);
  for (const section of ['devDependencies', 'scripts'] as const) {
    const block = manifest[section];
    const before = original[section];
    if (block === undefined || !isPlainObject(before)) continue;
    const entries = Object.entries(ordering(block, before));
    const keys = Object.keys(before);
    const sorted = section === 'devDependencies' && keys.every((key, index) => index === 0 || compareCodePoints(keys[index - 1]!, key) <= 0);
    ordered[section] = Object.fromEntries(sorted ? entries.toSorted(([a], [b]) => compareCodePoints(a, b)) : entries);
  }
  return ordered;
}

function ordering(value: Record<string, unknown>, reference: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(reference)) if (key in value) out[key] = value[key];
  for (const [key, entry] of Object.entries(value)) if (!(key in out)) out[key] = entry;
  return out;
}
