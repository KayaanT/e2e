/** Whether a path names a browser this process can start. */

import { accessSync, closeSync, constants, openSync, readSync, statSync } from 'node:fs';

/**
 * Whether a path names a file this process may run: on Windows, a file that
 * opens with the `MZ` signature of an executable, which a shortcut or a
 * script does not, as `@e2e-dev/electron` checks it.
 */
export function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== 'win32') {
      accessSync(file, constants.X_OK);
      return true;
    }
    const handle = openSync(file, 'r');
    try {
      const signature = Buffer.alloc(2);
      return readSync(handle, signature, 0, 2, 0) === 2 && signature.toString('latin1') === 'MZ';
    } finally {
      closeSync(handle);
    }
  } catch {
    return false;
  }
}
