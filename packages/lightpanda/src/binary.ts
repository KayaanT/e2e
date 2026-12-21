import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';

const INSTALL_URL = 'https://lightpanda.io/docs/open-source/installation';
const NAME = 'lightpanda';
const PATH_VARIABLE = 'LIGHTPANDA_PATH';

export function findBinary(env: Readonly<Record<string, string | undefined>>): string {
  const named = env[PATH_VARIABLE]?.trim();
  if (named !== undefined && named !== '') return named;
  const onPath = (env['PATH'] ?? '').split(path.delimiter).filter((dir) => dir !== '');
  const home = env['HOME'] ?? env['USERPROFILE'];
  const candidates = [
    ...onPath.map((dir) => path.join(dir, NAME)),
    ...(home === undefined ? [] : [path.join(home, '.lightpanda', NAME), path.join(home, '.local', 'bin', NAME)]),
  ];
  const found = candidates.find(isExecutable);
  if (found === undefined) {
    throw new Error(`lightpanda is not on PATH, in ~/.lightpanda, or in ~/.local/bin; install it (${INSTALL_URL}) or set ${PATH_VARIABLE}`);
  }
  return found;
}

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}
