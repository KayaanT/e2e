import { execFileSync } from 'node:child_process';
import { relative } from 'node:path';
import { peerFloors } from './peer-floors.ts';
import { agentDevicePins, engineReleases } from './agent-device-pins.ts';
import { REPO_ROOT, isWidePeerRange, publicPackages, siblingPeers } from './public-packages.ts';

const packages = publicPackages();
const siblings = new Set(packages.map(({ manifest }) => manifest.name));
const problems: string[] = [];
const checked: string[] = [];
for (const { path, manifest } of packages) {
  for (const [peer, range] of siblingPeers(manifest.peerDependencies, siblings)) {
    checked.push(`${manifest.name} on ${peer} (${range})`);
    if (!isWidePeerRange(range)) {
      problems.push(
        `${relative(REPO_ROOT, path)}: ${peer} peer is ${JSON.stringify(range)}, expected >=<major.minor.patch> <major+1>; run \`node scripts/restore-peer-ranges.ts\``,
      );
    }
  }
}

function git(...args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return undefined;
  }
}

const floors = await peerFloors(packages, git);
problems.push(...floors.problems);
for (const note of floors.notes) process.stderr.write(`${note}\n`);

const pins = agentDevicePins(packages.map(({ manifest }) => manifest), engineReleases(git));
problems.push(...pins.problems);
for (const note of pins.notes) process.stderr.write(`${note}\n`);

if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`peer ranges: ${checked.toSorted().join(', ')} as wide ranges\n`);
  process.stdout.write(`agent-device: ${pins.pinned.join(', ')} on ${String(pins.version)}\n`);
}
