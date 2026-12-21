import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function runsFromCheckout(moduleUrl: string): boolean {
  try {
    return existsSync(fileURLToPath(new URL('../../src/cli/index.ts', moduleUrl)));
  } catch {
    return false;
  }
}
