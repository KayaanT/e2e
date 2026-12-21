import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '@e2e-dev/core/lib/internal/atomic-write';

export async function writeTextReport(filePath: string, content: string): Promise<void> {
  mkdirSync(path.dirname(filePath), { recursive: true });
  await writeFileAtomic(filePath, content);
}

export async function writeJsonReport(filePath: string, document: unknown): Promise<void> {
  await writeTextReport(filePath, `${JSON.stringify(document, null, 2)}\n`);
}

export function toPosixPath(relative: string): string {
  return relative.split(path.sep).join(path.posix.sep);
}

export function posixRelative(from: string, to: string): string {
  return toPosixPath(path.relative(from, to)) || '.';
}
