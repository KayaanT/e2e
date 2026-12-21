import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Report1Document } from '../report/build.ts';
import { writeJsonReport } from '../report/write.ts';
import { fileDurationsOf, previousFileDurations } from './last-run.ts';

const TIMINGS_SCHEMA_VERSION = 'timings-1';

const MAX_TIMINGS_BYTES = 8 * 1024 * 1024;

const NEW_RUN_WEIGHT = 1 / 3;

const KEY_SEPARATOR = '::';

const KEY_PATTERN = /^(?!\.+::)[A-Za-z0-9_.-]+::(?!\/)(?![A-Za-z]:)(?!.*\\)(?!\.\.?(?:\/|$))(?!.*\/\.\.?(?:\/|$))(?!.*\/\/)[^/]+(?:\/[^/]+)*$/u;

async function readTimingsFile(file: string): Promise<ReadonlyMap<string, number> | undefined> {
  try {
    if ((await stat(file)).size > MAX_TIMINGS_BYTES) return undefined;
    const document: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (typeof document !== 'object' || document === null || Array.isArray(document)) return undefined;
    const { schemaVersion, files, ...rest } = document as Record<string, unknown>;
    if (schemaVersion !== TIMINGS_SCHEMA_VERSION || Object.keys(rest).length > 0) return undefined;
    if (typeof files !== 'object' || files === null || Array.isArray(files)) return undefined;
    const durations = new Map<string, number>();
    for (const [key, ms] of Object.entries(files)) {
      if (!KEY_PATTERN.test(key) || typeof ms !== 'number' || !Number.isSafeInteger(ms) || ms < 0) return undefined;
      durations.set(key, ms);
    }
    return durations;
  } catch {
    return undefined;
  }
}

export async function loadTimings(timingsPath: string, reportPath: string): Promise<ReadonlyMap<string, number>> {
  return (await readTimingsFile(timingsPath)) ?? (await previousFileDurations(reportPath));
}

function mergeTimings(
  history: ReadonlyMap<string, number>,
  measured: ReadonlyMap<string, number>,
  keep: (target: string, file: string) => boolean,
): Record<string, number> {
  const merged = new Map(history);
  for (const [key, ms] of measured) {
    const before = history.get(key);
    merged.set(key, before === undefined ? ms : Math.round(before + (ms - before) * NEW_RUN_WEIGHT));
  }
  const files: Record<string, number> = {};
  for (const key of [...merged.keys()].toSorted()) {
    const at = key.indexOf(KEY_SEPARATOR);
    if (at < 0 || !keep(key.slice(0, at), key.slice(at + KEY_SEPARATOR.length))) continue;
    files[key] = Math.round(merged.get(key)!);
  }
  return files;
}

export interface WriteTimingsOptions {
  readonly timingsPath: string;
  readonly history: ReadonlyMap<string, number>;
  readonly projectRoot: string;
  readonly targets: ReadonlySet<string>;
}

export async function writeTimings(document: Report1Document, options: WriteTimingsOptions): Promise<void> {
  const measured = fileDurationsOf(document);
  if (measured.size === 0) return;
  const files = mergeTimings(
    options.history,
    measured,
    (target, file) => options.targets.has(target) && existsSync(path.resolve(options.projectRoot, file)),
  );
  await writeJsonReport(options.timingsPath, { schemaVersion: TIMINGS_SCHEMA_VERSION, files });
}
