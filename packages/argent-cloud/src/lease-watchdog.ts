import { existsSync } from 'node:fs';
import { appendFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type CloudSession, logout, stopSession } from './cloud.ts';
import { alive, identify, reap, registeredDaemon, shimRunning, UNRELEASED } from './teardown.ts';

const env = process.env;
const dir = env['ARGENT_LEASE_DIR'];
const owner = Number(env['ARGENT_LEASE_OWNER']);
const ownerStart = env['ARGENT_LEASE_OWNER_START'];

async function ownerAlive(): Promise<boolean> {
  if (!alive(owner)) return false;
  const now = ownerStart ? (await identify(owner))?.start : undefined;
  return now === undefined || now === ownerStart;
}

if (dir !== undefined && Number.isInteger(owner)) {
  while (existsSync(dir) && !existsSync(path.join(dir, UNRELEASED)) && await ownerAlive()) await sleep(1000);
  if (existsSync(dir)) await takeOver(dir);
}

async function takeOver(lease: string): Promise<void> {
  const session: CloudSession = { bin: path.join(lease, 'argent-cloud'), env };
  const daemon = await registeredDaemon(path.join(lease, 'state'));
  if (daemon !== undefined) await reap(daemon, 0);
  for (const deadline = Date.now() + 10_000; Date.now() < deadline && await shimRunning(lease);) await sleep(250);
  await writeFile(path.join(lease, 'released'), '').catch(() => {});
  let loggedOut = false;
  for (let attempt = 1; attempt <= 3 && !loggedOut; attempt++) {
    if (attempt > 1) await sleep(2000);
    loggedOut = await logout(session, AbortSignal.timeout(70_000)).then(() => true, () => false);
  }
  if (!loggedOut && env['ARGENT_SHIM_LOG']) {
    await appendFile(env['ARGENT_SHIM_LOG'], `${new Date().toISOString()} lease-watchdog: argent-cloud logout failed 3 times; session ${env['ARGENT_CLOUD_SESSION']} may still hold a machine; lease directory ${lease} kept\n`).catch(() => {});
  }
  await stopSession(session).catch(() => {});
  if (loggedOut) await rm(lease, { recursive: true, force: true });
}
