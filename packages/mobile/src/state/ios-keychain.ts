import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { EngineError } from '@e2e-dev/core/engine';
import { MAX_STATE_UNCOMPRESSED_BYTES } from './codec.ts';
import type { CommandExecOptions, StateCommandRunner } from './runner.ts';

function iosSimulatorDataRoot(containerPath: string, udid: string): string {
  const marker = `${path.sep}Containers${path.sep}Data${path.sep}Application${path.sep}`;
  const index = containerPath.indexOf(marker);
  if (index > 0) return containerPath.slice(0, index);
  return path.join(homedir(), 'Library', 'Developer', 'CoreSimulator', 'Devices', udid, 'data');
}

export function simulatorKeychainPath(containerPath: string, udid: string): string {
  return path.join(iosSimulatorDataRoot(containerPath, udid), 'Library', 'Keychains', 'keychain-2-debug.db');
}

export async function captureIosKeychain(
  udid: string,
  containerPath: string,
  runner: StateCommandRunner,
  options: CommandExecOptions,
  limits?: {
    readonly maxUncompressedBytes?: number;
    readonly onUncompressedBytes?: (bytes: number) => void;
  },
): Promise<Buffer | undefined> {
  const keychainPath = simulatorKeychainPath(containerPath, udid);
  if (!existsSync(keychainPath)) return undefined;
  const maxUncompressed = limits?.maxUncompressedBytes ?? MAX_STATE_UNCOMPRESSED_BYTES;
  const backup = await runner.backupSqlite(keychainPath, { ...options, maxBytes: Math.max(0, maxUncompressed) });
  if (backup === undefined) {
    throw new EngineError(
      'ENGINE_FAILURE',
      `could not back up iOS simulator keychain database on simulator ${udid}`,
      { retryable: false },
    );
  }
  limits?.onUncompressedBytes?.(backup.length);
  return backup;
}

export async function restoreIosKeychain(
  udid: string,
  containerPath: string,
  keychainDb: Buffer | undefined,
  runner: StateCommandRunner,
  options: CommandExecOptions,
): Promise<void> {
  const keychainPath = simulatorKeychainPath(containerPath, udid);
  const keychainsDir = path.dirname(keychainPath);
  if (keychainDb !== undefined) {
    mkdirSync(keychainsDir, { recursive: true, mode: 0o700 });
    const stagingPath = path.join(keychainsDir, `keychain-2-debug.db.e2e-${randomBytes(6).toString('hex')}`);
    try {
      writeFileSync(stagingPath, keychainDb, { mode: 0o600 });
      chmodSync(stagingPath, 0o600);
      renameSync(stagingPath, keychainPath);
    } catch (cause) {
      rmSync(stagingPath, { force: true });
      throw cause;
    }
    rmSync(`${keychainPath}-wal`, { force: true });
    rmSync(`${keychainPath}-shm`, { force: true });
    await kickstartIosService(udid, 'com.apple.securityd', runner, options);
  } else if (existsSync(keychainPath)) {
    await resetIosKeychain(udid, runner, options);
  }
}

export async function resetIosKeychain(udid: string, runner: StateCommandRunner, options: CommandExecOptions): Promise<void> {
  const result = await runner.execText('xcrun', ['simctl', 'keychain', udid, 'reset'], options);
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim();
    throw new EngineError(
      'ENGINE_FAILURE',
      `could not reset iOS simulator keychain on simulator ${udid}${detail === '' ? '' : `: ${detail}`}`,
      { retryable: false },
    );
  }
}

async function kickstartIosService(
  udid: string,
  service: string,
  runner: StateCommandRunner,
  options: CommandExecOptions,
): Promise<void> {
  const fg = await runner.execText(
    'xcrun',
    ['simctl', 'spawn', udid, 'launchctl', 'kickstart', '-k', `user/foreground/${service}`],
    options,
  );
  if (fg.exitCode === 0) return;
  const sys = await runner.execText(
    'xcrun',
    ['simctl', 'spawn', udid, 'launchctl', 'kickstart', '-k', `system/${service}`],
    options,
  );
  if (sys.exitCode === 0) return;
  const detail = sys.stderr.trim() || fg.stderr.trim();
  throw new EngineError(
    'ENGINE_FAILURE',
    `could not restart iOS simulator service "${service}" on simulator ${udid}${detail === '' ? '' : `: ${detail}`}`,
    { retryable: false },
  );
}
