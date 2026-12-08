/**
 * Refuses to publish a platform package whose native addon was not built
 * for the version being published: the `prepublishOnly` of a platform
 * package such as `@e2e-dev/desktop-darwin-*`, the counterpart of
 * `scripts/check-dist.ts`. `build-native.ts --out <package>` and
 * `place-native.ts` write the addon and its stamp. The addon is the
 * package's `main`, which npm packs whatever `files` says.
 *
 * With `--all` it checks every platform package of the addon, before a
 * publish starts: `canary:publish` runs it, so an addon missing for one
 * platform (the Windows one, which a Mac cannot build) stops the publish
 * before any package goes out, not after the others have.
 *
 * Usage: `node ../../../../scripts/native/check-native.ts <addon>`, from the platform package directory, or
 * `node scripts/native/check-native.ts <addon> --all` from anywhere.
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { type Addon, findAddon, platformPackageDir, scriptArgs } from './addons.ts';

/** What is wrong with the platform package in `dir`, or nothing when it may be published. */
function problem(addon: Addon, dir: string): string | undefined {
  const { name, version, main } = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name: string; version: string; main: string };
  if (!existsSync(path.join(dir, main))) {
    return `${name}@${version}: ${main} is missing; build it with \`node scripts/native/build-native.ts ${addon.name} --target <triple> --out <this package>\` first`;
  }
  // The addon links MIT and Apache-2.0 crates, whose notices must go with every copy (`native-licenses.ts`).
  if (!existsSync(path.join(dir, 'THIRD_PARTY_LICENSES.md'))) {
    return `${name}@${version}: THIRD_PARTY_LICENSES.md is missing; write it with \`node scripts/native/native-licenses.ts ${addon.name}\``;
  }
  const stampFile = path.join(dir, '.build.json');
  const stamp = existsSync(stampFile) ? (JSON.parse(readFileSync(stampFile, 'utf8')) as { version?: string }) : {};
  if (stamp.version !== version) return `${name}@${version}: ${main} was built for ${stamp.version ?? 'an unknown version'}; build it again first`;
  return undefined;
}

const [addonName, ...flags] = scriptArgs();
const addon = findAddon(addonName);
const dirs = flags.includes('--all') ? Object.values(addon.targets).map((platform) => platformPackageDir(addon, platform)) : [process.cwd()];
const problems = dirs.map((dir) => problem(addon, dir)).filter((text) => text !== undefined);
for (const text of problems) process.stderr.write(`${text}\n`);
if (problems.length > 0) process.exit(1);
