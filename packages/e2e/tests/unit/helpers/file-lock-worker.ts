import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { withFileLock } from '../../../src/internal/file-lock.ts';

const [lockPath, log, exitedPid, startAt, stop] = process.argv.slice(2) as [string, string, string, string, string];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function readLock(): string | undefined {
  try {
    return readFileSync(lockPath, 'utf8');
  } catch {
    return undefined;
  }
}

await sleep(Number(startAt) - Date.now());
while (!existsSync(stop)) {
  await withFileLock(lockPath, 20_000, () => new Error('lock wait timed out'), async () => {
    appendFileSync(log, `+${process.pid}\n`);
    const token = readLock() ?? '';
    await sleep(1);
    if (readLock() !== token) appendFileSync(log, `!${process.pid}\n`);
    if (Math.random() < 0.5) {
      appendFileSync(log, `-${process.pid}\n`);
      return;
    }
    const [host] = token.split(' ');
    appendFileSync(log, `x${process.pid}\n`);
    writeFileSync(lockPath, `${host} ${exitedPid} crashed`);
  });
}
