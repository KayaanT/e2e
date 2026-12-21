import { readJson } from '@e2e-dev/core/lib/internal/package-version';

const SIBLING_VERSIONS = readJson(import.meta.url, './sibling-versions.json') as Readonly<Record<string, string>> | undefined;

export function dependencyRange(version: string | undefined): string {
  if (version === undefined) return '0.x';
  return version.includes('-') ? version : `^${version}`;
}

export function siblingDependency(name: string): Readonly<Record<string, string>> {
  return { [name]: dependencyRange(SIBLING_VERSIONS?.[name]) };
}

export function recordedSiblingRange(name: string): string | undefined {
  const version = SIBLING_VERSIONS?.[name];
  return version === undefined ? undefined : dependencyRange(version);
}

