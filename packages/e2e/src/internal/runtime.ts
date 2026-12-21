type Version = readonly [major: number, minor: number, patch: number];

type ReleaseRange = { readonly line: number; readonly since: Version } | { readonly since: Version };

function parse(version: string): Version {
  const [major = 0, minor = 0, patch = 0] = version
    .replace(/^v/, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
  return [major, minor, patch];
}

function atLeast(have: Version, need: Version): boolean {
  for (let i = 0; i < 3; i += 1) {
    if (have[i] !== need[i]) return have[i]! > need[i]!;
  }
  return true;
}

function within(version: string, ranges: readonly ReleaseRange[]): boolean {
  const have = parse(version);
  return ranges.some((range) => ('line' in range ? have[0] === range.line : true) && atLeast(have, range.since));
}

const SUPPORTED: readonly ReleaseRange[] = [
  { line: 22, since: [22, 22, 3] },
  { since: [24, 8, 0] },
];

export const SUPPORTED_NODE_RANGE = SUPPORTED.map((range) => `${'line' in range ? '^' : '>='}${range.since.join('.')}`).join(' || ');

const BUN_FLOOR: Version = [1, 4, 3];

export const SUPPORTED_BUN_RANGE = `>=${BUN_FLOOR.join('.')}`;

export const onBun: boolean = process.versions['bun'] !== undefined;

function unsupportedNodeMessage(current: string): string | undefined {
  if (within(current, SUPPORTED)) return undefined;
  const required = SUPPORTED.map((range) => ('line' in range ? `${range.since.join('.')} or newer on Node.js ${range.line}` : `${range.since.join('.')} or newer`)).join(', or ');
  return `e2e requires Node.js ${required}; this is Node.js ${current.replace(/^v/, '')}. Upgrade Node.js, or switch versions with your version manager (nvm install 24, fnm install 24, volta install node@24).`;
}

function unsupportedBunMessage(current: string): string | undefined {
  if (atLeast(parse(current), BUN_FLOOR)) return undefined;
  return `e2e requires Bun ${BUN_FLOOR.join('.')} or newer; this is Bun ${current}. Upgrade Bun (bun upgrade), or run the CLI with Node.js (npx e2e).`;
}

export function unsupportedRuntimeMessage(
  versions: Pick<NodeJS.ProcessVersions, 'node'> & { readonly bun?: string | undefined; readonly deno?: string | undefined } = process.versions,
): string | undefined {
  if (versions.deno !== undefined) return `e2e runs on Node.js or Bun, not Deno ${versions.deno}: run the CLI with Node.js (npx e2e).`;
  return versions.bun === undefined ? unsupportedNodeMessage(versions.node) : unsupportedBunMessage(versions.bun);
}
