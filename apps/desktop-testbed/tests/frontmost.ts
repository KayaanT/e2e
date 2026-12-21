import { execFileSync } from 'node:child_process';

export const TESTBED_APP = 'dev.e2e.desktop-testbed.sign-in';

export function frontmost(): string | undefined {
  const front = execFileSync('lsappinfo', ['front'], { encoding: 'utf8' }).trim();
  const info = execFileSync('lsappinfo', ['info', '-only', 'bundleid', front], { encoding: 'utf8' });
  return /bundleID="([^"]+)"/.exec(info)?.[1];
}
