import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { holdInstallLock, INCOMPLETE_INSTALL, installLockPath } from './install-lock.ts';

const [script] = process.argv.slice(2) as [string];
const directory = path.dirname(script);

const release = await holdInstallLock(installLockPath(directory), () => {
  console.log('waiting for another run that is downloading the Electron binary');
});
const incomplete = path.join(directory, INCOMPLETE_INSTALL);
const pathFile = path.join(directory, 'path.txt');
process.on('exit', (code) => {
  try {
    if (code === 0 && existsSync(pathFile)) rmSync(incomplete, { force: true });
  } finally {
    release();
  }
});
const name = existsSync(pathFile) ? readFileSync(pathFile, 'utf8').trim() : '';
const dist = path.join(directory, 'dist');
if (!name || !existsSync(path.join(dist, name))) {
  mkdirSync(dist, { recursive: true });
  writeFileSync(incomplete, '');
  rmSync(pathFile, { force: true });
}
createRequire(script)(script);
