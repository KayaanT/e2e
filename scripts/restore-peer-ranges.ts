import { writeFileSync } from 'node:fs';
import { isWidePeerRange, publicPackages, siblingPeers, widePeerRange } from './public-packages.ts';

const packages = publicPackages();
const versions = new Map(packages.map(({ manifest }) => [manifest.name, manifest.version]));
const siblings = new Set(versions.keys());

let restored = 0;
for (const { path, manifest } of packages) {
  const peers = manifest.peerDependencies;
  const pinned = siblingPeers(peers, siblings).filter(([, range]) => !isWidePeerRange(range));
  if (peers === undefined || pinned.length === 0) continue;
  for (const [peer, current] of pinned) {
    const version = versions.get(peer);
    if (version === undefined) {
      console.error(`${peer} has no version to restore the peer of ${manifest.name} from`);
      process.exit(1);
    }
    peers[peer] = widePeerRange(version);
    console.log(`${manifest.name}: ${peer} peer ${current} -> ${peers[peer]}`);
    restored += 1;
  }
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
}
if (restored === 0) console.log('every peer on a sibling package already reads a wide range');
