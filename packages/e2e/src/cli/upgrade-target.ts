import { InvalidArgumentError } from 'commander';
import { formatVersion, parseVersion } from '../internal/semver.ts';

export type UpgradeTarget = { readonly kind: 'tag'; readonly tag: string } | { readonly kind: 'version'; readonly version: string };

const DIST_TAG = /^[a-z][a-z0-9._-]*$/iu;

export function parseUpgradeTarget(value: string): UpgradeTarget {
  const version = parseVersion(value);
  if (version !== undefined) return { kind: 'version', version: formatVersion(version) };
  if (DIST_TAG.test(value) && !/^v?\d/u.test(value)) return { kind: 'tag', tag: value };
  throw new InvalidArgumentError('must be a version such as 0.22.0 or a dist-tag such as latest or nightly, not a range');
}
