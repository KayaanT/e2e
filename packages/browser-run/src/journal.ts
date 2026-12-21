import { createHash } from 'node:crypto';
import { mkdir, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const SESSION_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export class LeaseJournal {
  private readonly dir: string;

  constructor(account: string, runId: string, targetName: string) {
    const key = createHash('sha256').update(JSON.stringify([account, runId, targetName])).digest('hex');
    this.dir = path.join(tmpdir(), 'e2e-browser-run', key);
  }

  private file(id: string): string {
    if (!SESSION_ID.test(id)) throw new Error('Cloudflare Browser Run journal requires a valid session ID');

    return path.join(this.dir, id);
  }

  async remember(id: string): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await writeFile(this.file(id), '', { mode: 0o600 });
  }

  async forget(id: string): Promise<void> {
    await rm(this.file(id), { force: true });
  }

  async outstanding(): Promise<string[]> {
    const entries = await readdir(this.dir, { withFileTypes: true }).catch((cause: unknown) => {
      if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return [];
      throw cause;
    });

    return entries.flatMap((entry) => entry.isFile() && SESSION_ID.test(entry.name) ? [entry.name] : []);
  }

  async prune(): Promise<void> {
    await rmdir(this.dir).catch((cause: unknown) => {
      const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
      if (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST') return;
      throw cause;
    });
  }
}
