import { compareVersions, parseVersion } from './semver.ts';

const LATEST_URL = 'https://registry.npmjs.org/e2e/latest';
const RELEASE = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;

export function isRelease(version: string): boolean {
  return RELEASE.test(version);
}

export async function latestRelease(fetchImpl: typeof fetch, timeoutMs: number): Promise<string | undefined> {
  try {
    const response = await fetchImpl(LATEST_URL, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    const version = typeof body === 'object' && body !== null && 'version' in body ? body.version : undefined;
    return typeof version === 'string' && isRelease(version) ? version : undefined;
  } catch {
    return undefined;
  }
}

export function olderThan(version: string, latest: string): boolean {
  const a = parseVersion(version);
  const b = parseVersion(latest);
  return a !== undefined && b !== undefined && compareVersions(a, b) < 0;
}
