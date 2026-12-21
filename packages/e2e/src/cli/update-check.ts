import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import picocolors from 'picocolors';
import { isCiMode } from '@e2e-dev/core/lib/config/ci';
import { writeFileAtomicSync } from '@e2e-dev/core/lib/internal/atomic-write';
import { envFlag } from '@e2e-dev/core/lib/internal/env';
import { detectWorkspacePackageManager, execCommand, readPackageManifest } from '../internal/package-manager.ts';
import { isPlainObject } from '@e2e-dev/core/lib/internal/options';
import { declaringPackage, RUNNER } from '../internal/project-package.ts';
import { isRelease, latestRelease, olderThan } from '../internal/release.ts';
import { telemetryConfigDir } from '../telemetry/store.ts';
import { REPOSITORY_URL } from './docs-url.ts';
import { updateStarLine } from './star.ts';

const FILE_NAME = 'update-check.json';
const CHECK_INTERVAL_MS = 86_400_000;
const FETCH_TIMEOUT_MS = 1_500;
const CHANGELOG_URL = `${REPOSITORY_URL}/blob/main/packages/e2e/CHANGELOG.md`;
const SILENT_COMMANDS: ReadonlySet<string> = new Set(['mcp', 'upgrade']);
const STARRING_COMMANDS: ReadonlySet<string> = new Set(['init']);

interface CheckRecord {
  readonly checkedAt: number;
  readonly latest?: string;
}

export interface UpdateCheckOptions {
  readonly version: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly checkout?: boolean;
  readonly interactive?: boolean;
  readonly configDir?: string;
  readonly cwd?: string;
  readonly fetch?: typeof fetch;
  readonly write?: (text: string) => void;
  readonly now?: () => number;
}

function readRecord(filePath: string): CheckRecord | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!isPlainObject(raw)) return undefined;
    const { checkedAt, latest } = raw;
    if (typeof checkedAt !== 'number') return undefined;
    return typeof latest === 'string' && isRelease(latest) ? { checkedAt, latest } : { checkedAt };
  } catch {
    return undefined;
  }
}

function upgradeCommand(cwd: string, env: NodeJS.ProcessEnv): string {
  let nearest: string | undefined;
  for (let dir = cwd; nearest === undefined; dir = path.dirname(dir)) {
    if (readPackageManifest(dir) !== undefined) nearest = dir;
    if (path.dirname(dir) === dir) break;
  }
  const manager = declaringPackage(cwd, RUNNER, env)?.manager ?? detectWorkspacePackageManager(nearest ?? cwd, env).manager;
  return execCommand(manager, 'e2e upgrade');
}

export class UpdateCheck {
  private readonly options: UpdateCheckOptions;
  private readonly env: NodeJS.ProcessEnv;
  private readonly enabled: boolean;
  private started = false;
  private command: string | undefined;
  private latest: string | undefined;
  private pending: Promise<void> | undefined;

  constructor(options: UpdateCheckOptions) {
    this.options = options;
    this.env = options.env ?? process.env;
    const env = this.env;
    this.enabled =
      options.checkout !== true &&
      (options.interactive ?? process.stderr.isTTY === true) &&
      !isCiMode(env) &&
      !['E2E_UPDATE_CHECK_DISABLED', 'NO_UPDATE_NOTIFIER', 'E2E_TELEMETRY_DISABLED', 'DO_NOT_TRACK'].some((name) =>
        envFlag(env, name),
      );
  }

  private get filePath(): string {
    return path.join(this.options.configDir ?? telemetryConfigDir(this.env), FILE_NAME);
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  start(command: string): void {
    if (!this.enabled || this.started || SILENT_COMMANDS.has(command)) return;
    this.started = true;
    this.command = command;
    const record = readRecord(this.filePath);
    this.latest = record?.latest;
    if (record === undefined || this.now() - record.checkedAt >= CHECK_INTERVAL_MS) this.pending = this.refresh();
  }

  private async refresh(): Promise<void> {
    const latest = (await latestRelease(this.options.fetch ?? fetch, FETCH_TIMEOUT_MS)) ?? this.latest;
    this.latest = latest;
    const record: CheckRecord = latest === undefined ? { checkedAt: this.now() } : { checkedAt: this.now(), latest };
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true });
      writeFileAtomicSync(this.filePath, `${JSON.stringify(record)}\n`);
    } catch {
    }
  }

  async notify(): Promise<void> {
    if (!this.started) return;
    await this.pending;
    const latest = this.latest;
    if (latest === undefined || !olderThan(this.options.version, latest)) return;
    const install = upgradeCommand(this.options.cwd ?? process.cwd(), this.env);
    const write = this.options.write ?? ((text: string) => void process.stderr.write(text));
    write(
      [
        '',
        `${picocolors.yellow('Update available')} ${picocolors.dim(this.options.version)} → ${picocolors.green(latest)}`,
        `Run ${picocolors.cyan(install)} to update. Changelog: ${picocolors.underline(CHANGELOG_URL)}`,
        '',
      ].join('\n') + (STARRING_COMMANDS.has(this.command ?? '') ? '\n' : updateStarLine(this.env)),
    );
  }
}
