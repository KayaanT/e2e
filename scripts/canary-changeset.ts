import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, publicPackages } from './public-packages.ts';

const CHANGESET = join(REPO_ROOT, '.changeset', 'canary.md');

const names = publicPackages().map(({ manifest }) => manifest.name);

if (names.length === 0) {
  console.error('no publishable package under packages/');
  process.exit(1);
}

const frontmatter = names.toSorted().map((name) => `"${name}": patch`).join('\n');
writeFileSync(CHANGESET, `---\n${frontmatter}\n---\n\nCanary build.\n`);
console.log(`wrote .changeset/canary.md for ${names.join(', ')}`);
