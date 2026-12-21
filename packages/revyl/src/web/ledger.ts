import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SESSION_ID = /^[A-Za-z0-9-]{1,128}$/;

function dirFor(runId: string, targetName: string): string {
  const run = runId.replace(/[^A-Za-z0-9_-]/g, '_');
  const target = createHash('sha256').update(targetName).digest('hex').slice(0, 16);
  return path.join(tmpdir(), 'e2e-revyl', run, target);
}

function markerFor(runId: string, targetName: string, sessionId: string): string {
  if (!SESSION_ID.test(sessionId)) throw new Error(`session id ${JSON.stringify(sessionId)} is not one the provider picks`);
  return path.join(dirFor(runId, targetName), sessionId);
}

function isMissing(cause: unknown): boolean {
  return cause instanceof Error && 'code' in cause && cause.code === 'ENOENT';
}

export async function remember(runId: string, targetName: string, sessionId: string): Promise<void> {
  const marker = markerFor(runId, targetName, sessionId);
  await mkdir(path.dirname(marker), { recursive: true, mode: 0o700 });
  await writeFile(marker, '', { mode: 0o600 });
}

export async function forget(runId: string, targetName: string, sessionId: string): Promise<void> {
  await rm(markerFor(runId, targetName, sessionId), { force: true });
}

export async function remembered(runId: string, targetName: string): Promise<string[]> {
  const entries = await readdir(dirFor(runId, targetName), { withFileTypes: true }).catch((cause: unknown) => {
    if (isMissing(cause)) return [];
    throw cause;
  });
  return entries.flatMap((entry) => (entry.isFile() && SESSION_ID.test(entry.name) ? [entry.name] : []));
}

export async function prune(runId: string, targetName: string): Promise<void> {
  const dir = dirFor(runId, targetName);
  for (const empty of [dir, path.dirname(dir)]) {
    await rmdir(empty).catch((cause: unknown) => {
      const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
      if (isMissing(cause) || code === 'ENOTEMPTY' || code === 'EEXIST') return;
      throw cause;
    });
  }
}
