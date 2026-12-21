import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { isCiMode } from '@e2e-dev/core/lib/config/ci';
import { envValue } from '@e2e-dev/core/lib/internal/env';
import { detectPackageManager } from '../internal/package-manager.ts';
import { plainToken } from './token.ts';

export interface TelemetryEnvironment {
  readonly os: NodeJS.Platform;
  readonly os_release: string;
  readonly arch: string;
  readonly cpu_count: number;
  readonly memory_gb: number;
  readonly docker: boolean;
  readonly wsl: boolean;
  readonly sandbox: string | null;
  readonly tty: boolean;
  readonly ci: boolean;
  readonly ci_name: string | null;
  readonly fleet: string | null;
  readonly coding_agent: string | null;
  readonly runtime: JsRuntime;
  readonly runtime_version: string;
  readonly node_version: string;
  readonly package_manager: string;
  readonly e2e_version: string;
}

const CI_VENDORS: readonly (readonly [variable: string, name: string])[] = [
  ['GITHUB_ACTIONS', 'github-actions'],
  ['GITLAB_CI', 'gitlab'],
  ['CIRCLECI', 'circleci'],
  ['BUILDKITE', 'buildkite'],
  ['JENKINS_URL', 'jenkins'],
  ['TRAVIS', 'travis'],
  ['BITBUCKET_BUILD_NUMBER', 'bitbucket'],
  ['TF_BUILD', 'azure-pipelines'],
  ['TEAMCITY_VERSION', 'teamcity'],
  ['CODEBUILD_BUILD_ID', 'aws-codebuild'],
  ['VERCEL', 'vercel'],
  ['NETLIFY', 'netlify'],
  ['DRONE', 'drone'],
  ['SEMAPHORE', 'semaphore'],
  ['APPVEYOR', 'appveyor'],
  ['WOODPECKER', 'woodpecker'],
  ['EAS_BUILD', 'eas'],
  ['BITRISE_IO', 'bitrise'],
  ['CM_BUILD_ID', 'codemagic'],
  ['CI_XCODE_CLOUD', 'xcode-cloud'],
];

const CODING_AGENTS: readonly (readonly [variable: string, name: string])[] = [
  ['CLAUDECODE', 'claude-code'],
  ['CLAUDE_CODE', 'claude-code'],
  ['CURSOR_AGENT', 'cursor'],
  ['CURSOR_TRACE_ID', 'cursor'],
  ['CODEX_SANDBOX', 'codex'],
  ['CODEX_THREAD_ID', 'codex'],
  ['CODEX_CI', 'codex'],
  ['GEMINI_CLI', 'gemini-cli'],
  ['COPILOT_GITHUB_TOKEN', 'copilot'],
  ['COPILOT_MODEL', 'copilot'],
  ['COPILOT_ALLOW_ALL', 'copilot'],
  ['OPENCODE_CLIENT', 'opencode'],
  ['AUGMENT_AGENT', 'augment'],
  ['ANTIGRAVITY_AGENT', 'antigravity'],
  ['REPL_ID', 'replit'],
  ['AI_AGENT', 'other'],
];

export type JsRuntime = 'node' | 'bun' | 'deno';

const SANDBOXES: readonly (readonly [fragment: string, name: string])[] = [['firecracker', 'firecracker']];

function firstMarker(env: NodeJS.ProcessEnv, markers: readonly (readonly [string, string])[]): string | undefined {
  return markers.find(([variable]) => envValue(env, variable) !== undefined)?.[1];
}

function ciName(env: NodeJS.ProcessEnv): string | null {
  return firstMarker(env, CI_VENDORS) ?? (isCiMode(env) ? 'unknown' : null);
}

function inDocker(): boolean {
  if (existsSync('/.dockerenv')) return true;
  try {
    return readFileSync('/proc/1/cgroup', 'utf8').includes('docker');
  } catch {
    return false;
  }
}

function inWsl(env: NodeJS.ProcessEnv, release: string): boolean {
  return envValue(env, 'WSL_DISTRO_NAME') !== undefined || release.toLowerCase().includes('microsoft');
}

function sandboxName(release: string): string | null {
  const lower = release.toLowerCase();
  return SANDBOXES.find(([fragment]) => lower.includes(fragment))?.[1] ?? null;
}

export function fleetName(env: NodeJS.ProcessEnv): string | null {
  const value = envValue(env, 'E2E_TELEMETRY_FLEET')?.trim();
  return value === undefined ? null : plainToken(value);
}

export function statedIdentity(env: NodeJS.ProcessEnv): string | undefined {
  const fleet = fleetName(env);
  if (fleet !== null) return `fleet:${fleet}`;
  if (!isCiMode(env)) return undefined;
  const vendor = firstMarker(env, CI_VENDORS);
  if (vendor === undefined && firstMarker(env, CODING_AGENTS) !== undefined) return undefined;
  return `ci:${vendor ?? 'unknown'}`;
}

function runtime(versions: NodeJS.ProcessVersions): { readonly runtime: JsRuntime; readonly runtime_version: string } {
  const bun = versions['bun'];
  if (bun !== undefined) return { runtime: 'bun', runtime_version: bun };
  const deno = versions['deno'];
  if (deno !== undefined) return { runtime: 'deno', runtime_version: deno };
  return { runtime: 'node', runtime_version: versions.node };
}

export function collectEnvironment(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
  readonly version: string;
  readonly host?: { readonly release: string; readonly versions: NodeJS.ProcessVersions };
}): TelemetryEnvironment {
  const { env } = options;
  const { release, versions } = options.host ?? { release: os.release(), versions: process.versions };
  return {
    os: os.platform(),
    os_release: release,
    arch: os.arch(),
    cpu_count: os.cpus().length,
    memory_gb: Math.round(os.totalmem() / 2 ** 30),
    docker: inDocker(),
    wsl: inWsl(env, release),
    sandbox: sandboxName(release),
    tty: process.stdout.isTTY === true,
    ci: isCiMode(env),
    ci_name: ciName(env),
    fleet: fleetName(env),
    coding_agent: firstMarker(env, CODING_AGENTS) ?? null,
    ...runtime(versions),
    node_version: versions.node,
    package_manager: detectPackageManager(options.cwd, undefined, env),
    e2e_version: options.version,
  };
}
