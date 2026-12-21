import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { name, version } = JSON.parse(readFileSync('package.json', 'utf8')) as { name: string; version: string };
const stampPath = resolve('dist', '.build.json');

if (!existsSync(stampPath)) {
  console.error(`${name}@${version}: dist has no build stamp (${stampPath}); run \`pnpm run canary\` (or \`pnpm run build\`) first`);
  process.exit(1);
}

const stamp = JSON.parse(readFileSync(stampPath, 'utf8')) as { version?: string };
if (stamp.version !== version) {
  console.error(
    `${name}@${version}: dist was built for ${stamp.version ?? 'an unknown version'}; run \`pnpm run canary\` (or \`pnpm run build\`) first`,
  );
  process.exit(1);
}
