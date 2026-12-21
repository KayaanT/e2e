import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const directory = mkdtempSync(path.join(tmpdir(), 'e2e-desktop-tests-'));
process.env.TMPDIR = directory;

if (process.platform === 'win32') {
  process.env.TEMP = directory;
  process.env.TMP = directory;
}

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});
