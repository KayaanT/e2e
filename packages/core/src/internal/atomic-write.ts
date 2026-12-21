import { randomBytes } from 'node:crypto';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { rename, unlink, writeFile } from 'node:fs/promises';

export interface AtomicWriteOptions {
  readonly mode?: number;
}

function temporaryPath(filePath: string): string {
  return `${filePath}.${randomBytes(8).toString('hex')}.tmp`;
}

export async function writeFileAtomic(
  filePath: string,
  content: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const temporary = temporaryPath(filePath);
  try {
    await writeFile(temporary, content, { encoding: 'utf8', mode: options.mode });
    await rename(temporary, filePath);
  } catch (cause) {
    await unlink(temporary).catch(() => undefined);
    throw cause;
  }
}

export function writeFileAtomicSync(filePath: string, content: string, options: AtomicWriteOptions = {}): void {
  const temporary = temporaryPath(filePath);
  try {
    writeFileSync(temporary, content, { encoding: 'utf8', mode: options.mode });
    renameSync(temporary, filePath);
  } catch (cause) {
    try {
      unlinkSync(temporary);
    } catch {
    }
    throw cause;
  }
}
