import path from 'node:path';
import { ConfigurationError } from '@e2e-dev/core/lib/internal/errors';
import { isRecord, obj } from '@e2e-dev/core/lib/internal/objects';
import { rejectUnknownKeys } from '@e2e-dev/core/lib/internal/options';
import { insideProjectRoot } from '@e2e-dev/core/lib/internal/paths';
import { isSecret } from '@e2e-dev/core/lib/secrets';
import type { CommandConfig } from '../types/project.ts';
import { describeValue, timerMs } from '@e2e-dev/core/lib/config/validate';

export type Readiness = { readonly readyUrl: string } | { readonly waitForExit: true };

export type SpawnedCommand = Omit<CommandConfig, 'env'> & { readonly env?: Readonly<Record<string, string>> | undefined };

const COMMAND_KEYS: readonly string[] = Object.keys({
  executable: true,
  args: true,
  cwd: true,
  env: true,
  inheritEnv: true,
  startupTimeout: true,
  shutdownTimeout: true,
  log: true,
  reuseExisting: true,
} satisfies Record<keyof CommandConfig, true>);

function commandString(value: unknown, label: string): string {
  if (typeof value === 'string') return value;
  if (isSecret(value)) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${label} must be a string, got secrets.get(${JSON.stringify(value.name)}): only a target's app.basicAuth.password accepts a handle; pass the value itself, read from process.env`,
    );
  }
  throw new ConfigurationError('INVALID_CONFIG', `${label} must be a string, got ${describeValue(value)}`);
}

function inheritPattern(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new ConfigurationError('INVALID_CONFIG', `${label} must be a string, got ${describeValue(value)}`);
  if (value === '*') {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${label} cannot be "*": it would pass every variable to the app, model keys included; list the names or prefixes it needs`,
    );
  }
  if (!/^[^*=\s]+\*?$/.test(value)) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${label} must be a variable name or a prefix ending in * (such as "STRIPE_*"), got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

export function normalizeCommand(command: CommandConfig, label: string): CommandConfig {
  if (!isRecord(command)) throw new ConfigurationError('INVALID_CONFIG', `${label} must be an object`);
  rejectUnknownKeys(label, command, COMMAND_KEYS);
  const { executable, args, cwd, env, inheritEnv, startupTimeout, shutdownTimeout, log, reuseExisting } = command;
  if (typeof executable !== 'string' || executable.trim().length === 0) {
    throw new ConfigurationError('INVALID_CONFIG', `${label}.executable is required`);
  }
  if (args !== undefined && !Array.isArray(args)) {
    throw new ConfigurationError('INVALID_CONFIG', `${label}.args must be an array of strings`);
  }
  const strings = args?.map((arg: unknown, index) => commandString(arg, `${label}.args[${index}]`));

  if (env !== undefined && typeof env !== 'function' && !isRecord(env)) {
    throw new ConfigurationError('INVALID_CONFIG', `${label}.env must be an object of variable names to strings, like { PORT: '3000' }, or a function that returns one`);
  }

  const variables = env === undefined || typeof env === 'function' ? env : envVariables(env, `${label}.env`);

  if (inheritEnv !== undefined && !Array.isArray(inheritEnv)) {
    throw new ConfigurationError('INVALID_CONFIG', `${label}.inheritEnv must be an array of variable names`);
  }
  const inherit = inheritEnv?.map((entry: unknown, index) => inheritPattern(entry, `${label}.inheritEnv[${index}]`));
  if (cwd !== undefined && typeof cwd !== 'string') throw new ConfigurationError('INVALID_CONFIG', `${label}.cwd must be a string`);
  timerMs(startupTimeout, `${label}.startupTimeout`);
  timerMs(shutdownTimeout, `${label}.shutdownTimeout`);
  if (log !== undefined && (typeof log !== 'string' || log.trim() === '')) {
    throw new ConfigurationError('INVALID_CONFIG', `${label}.log must be a non-empty path`);
  }
  if (reuseExisting !== undefined && typeof reuseExisting !== 'boolean') {
    throw new ConfigurationError('INVALID_CONFIG', `${label}.reuseExisting must be a boolean`);
  }
  return Object.freeze(
    obj({
      executable,
      args: strings === undefined ? undefined : Object.freeze(strings),
      cwd,
      env: variables,
      inheritEnv: inherit === undefined ? undefined : Object.freeze(inherit),
      startupTimeout,
      shutdownTimeout,
      log,
      reuseExisting,
    }),
  );
}

export function envVariables(env: Readonly<Record<string, unknown>>, label: string): Readonly<Record<string, string>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(env)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [key, commandString(entry, `${label}.${key}`)]),
    ),
  );
}

export function checkLog(command: CommandConfig, label: string, projectRoot: string): void {
  if (command.log !== undefined && !insideProjectRoot(projectRoot, path.resolve(projectRoot, command.log))) {
    throw new ConfigurationError(
      'INVALID_CONFIG',
      `${label}.log must be a file inside the project root, got ${JSON.stringify(command.log)}`,
    );
  }
}

export function digestCommand(command: CommandConfig) {
  const { env, ...rest } = command;

  return obj({
    ...rest,
    env: env === undefined || typeof env === 'function' ? undefined : Object.fromEntries(Object.keys(env).map((key) => [key, { envName: key }])),
  });
}
