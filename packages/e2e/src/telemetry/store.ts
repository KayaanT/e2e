import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomicSync } from '@e2e-dev/core/lib/internal/atomic-write';
import { envValue } from '@e2e-dev/core/lib/internal/env';
import { timestamp } from '@e2e-dev/core/lib/internal/ids';

interface Preferences {
  enabled?: boolean;
  anonymousId?: string;
  salt?: string;
  createdAt?: string;
  notifiedAt?: string;
  noticeVersion?: number;
}

type Identified = Preferences & { anonymousId: string; salt: string };

const FILE_NAME = 'telemetry.json';
const DAY_MS = 86_400_000;
const HEX = /^[a-f0-9]{16,128}$/u;

export function preferencesPath(directory: string): string {
  return path.join(directory, FILE_NAME);
}

export function telemetryConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32') {
    const appData = envValue(env, 'APPDATA') ?? path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'e2e');
  }
  const configHome = envValue(env, 'XDG_CONFIG_HOME') ?? path.join(os.homedir(), '.config');
  return path.join(configHome, 'e2e');
}

function sanitize(value: unknown): Preferences {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const preferences: Preferences = {};
  if (typeof raw['enabled'] === 'boolean') preferences.enabled = raw['enabled'];
  if (typeof raw['anonymousId'] === 'string' && HEX.test(raw['anonymousId'])) {
    preferences.anonymousId = raw['anonymousId'];
  }
  if (typeof raw['salt'] === 'string' && HEX.test(raw['salt'])) preferences.salt = raw['salt'];
  if (typeof raw['createdAt'] === 'string' && !Number.isNaN(Date.parse(raw['createdAt']))) {
    preferences.createdAt = raw['createdAt'];
  }
  if (typeof raw['notifiedAt'] === 'string') preferences.notifiedAt = raw['notifiedAt'];
  if (typeof raw['noticeVersion'] === 'number') preferences.noticeVersion = raw['noticeVersion'];
  return preferences;
}

function readPreferences(filePath: string): Preferences | undefined {
  try {
    return sanitize(JSON.parse(readFileSync(filePath, 'utf8')));
  } catch {
    return undefined;
  }
}

function randomHex(): string {
  return randomBytes(16).toString('hex');
}

export class TelemetryStore {
  readonly path: string;
  readonly fresh: boolean;
  private preferences: Identified;

  private constructor(filePath: string, preferences: Identified, fresh: boolean) {
    this.path = filePath;
    this.preferences = preferences;
    this.fresh = fresh;
  }

  static open(directory: string): TelemetryStore | undefined {
    const filePath = preferencesPath(directory);
    const read = readPreferences(filePath);
    if (read?.anonymousId !== undefined && read.salt !== undefined) {
      return new TelemetryStore(filePath, { ...read, anonymousId: read.anonymousId, salt: read.salt }, false);
    }
    const store = new TelemetryStore(
      filePath,
      { ...read, anonymousId: randomHex(), salt: randomHex(), createdAt: timestamp() },
      true,
    );
    try {
      mkdirSync(directory, { recursive: true });
    } catch {
      return undefined;
    }
    return store.write() ? store : undefined;
  }

  get enabled(): boolean {
    return this.preferences.enabled !== false;
  }

  get anonymousId(): string {
    return this.preferences.anonymousId;
  }

  ageDays(now: number = Date.now()): number | undefined {
    const created = this.preferences.createdAt;
    if (created === undefined) return undefined;
    return Math.max(0, Math.floor((now - Date.parse(created)) / DAY_MS));
  }

  saveEnabled(value: boolean): boolean {
    this.preferences.enabled = value;
    return this.write();
  }

  reload(): void {
    const read = readPreferences(this.path);
    if (read === undefined) return;
    this.preferences = {
      ...read,
      anonymousId: read.anonymousId ?? this.preferences.anonymousId,
      salt: read.salt ?? this.preferences.salt,
    };
  }

  wasNotified(version: number): boolean {
    return this.preferences.notifiedAt !== undefined && (this.preferences.noticeVersion ?? 0) >= version;
  }

  markNotified(version: number, at: string): void {
    this.preferences.notifiedAt = at;
    this.preferences.noticeVersion = version;
    this.write();
  }

  private write(): boolean {
    try {
      writeFileAtomicSync(this.path, `${JSON.stringify(this.preferences, null, 2)}\n`, { mode: 0o600 });
      return true;
    } catch {
      return false;
    }
  }
}
