import { returnedEnv } from '../config/app.ts';
import type { ResolvedTarget } from '../config/project.ts';
import type { DebugTrace } from '@e2e-dev/core/lib/internal/debug';
import { ConfigurationError, errorMessage, InfrastructureError, isE2EError } from '@e2e-dev/core/lib/internal/errors';
import { sleep } from '@e2e-dev/core/lib/internal/time';
import { portOf } from '@e2e-dev/core/lib/internal/urls';
import { declaredCommands } from './declared-processes.ts';
import { DEFAULT_STARTUP_TIMEOUT_MS, ManagedProcess, type AppProcesses, type ManagedProcessHooks } from './managed-process.ts';
import { UNSHARED, type ProcessPool } from './process-pool.ts';

export interface ProcessHooks extends Omit<ManagedProcessHooks, 'unexpectedExit'> {
  readonly commandExited?: (targetNames: readonly string[], cause: InfrastructureError) => void;
}

type DeclaredProcessOptions = {
  readonly services?: ((target: ResolvedTarget) => Readonly<Record<string, unknown>>) | undefined;
  readonly pool?: ProcessPool | undefined;
};

const NO_SERVICES: Readonly<Record<string, unknown>> = Object.freeze({});

export async function startDeclaredProcesses(
  targets: readonly ResolvedTarget[],
  projectRoot: string,
  hooks: ProcessHooks,
  signal: AbortSignal,
  debug: DebugTrace,
  { services = () => NO_SERVICES, pool = UNSHARED }: DeclaredProcessOptions = {},
): Promise<AppProcesses> {
  const held: AppProcesses[] = [];
  const processes: AppProcesses = {
    async stop(onFailure) {
      for (const unit of held.splice(0).toReversed()) await unit.stop(onFailure);
    },
  };
  const onCleanupFailure = (failure: unknown): void => hooks.notice?.(`cleanup after a failed start: ${String(failure)}`);

  const envs = targets.some((target) => typeof target.app.command?.env === 'function')
    ? await commandEnvs(targets, services, signal)
    : new Map<string, Readonly<Record<string, string>>>();

  if (envs === undefined) {
    return processes;
  }

  try {
    for (const { label, command, readyUrl, key, targetNames } of declaredCommands(targets, envs)) {
      if (signal.aborted) {
        return processes;
      }

      const start = async (scope: AbortSignal, exited: () => void): Promise<AppProcesses> => {
        const app = new ManagedProcess(label, command, projectRoot, { readyUrl }, {
          ...hooks,
          ready: (readyLabel, url, durationMs, reused) => {
            if (reused && targetNames.some((name) => envs.has(name))) {
              hooks.notice?.(`${label}: the process at ${readyUrl} didn't get the variables from the target's env function. Restart it with them, or give fixed ports to the services it uses`);
            }

            hooks.ready?.(readyLabel, url, durationMs, reused);
          },
          unexpectedExit: (cause) => {
            exited();
            hooks.commandExited?.(targetNames, cause);
          },
        });

        const stop: AppProcesses['stop'] = async (onFailure) => {
          try {
            await app.stop();
          } catch (cause) {
            onFailure(cause);
          }
        };

        try {
          await debug.time(`app.start(${label})`, () => app.start(scope));
        } catch (cause) {
          await stop(onCleanupFailure);
          throw cause;
        }

        return { stop };
      };

      held.push(await pool.acquire(`${projectRoot}\0command:${key}`, start, signal));
    }

    return processes;
  } catch (cause) {
    await processes.stop(onCleanupFailure);
    throw cause;
  }
}

const STOPPED = Symbol('stopped');

type EnvCall = {
  readonly result: Promise<unknown>;
  readonly startedAt: number;
  settledAt?: number;
};

function startEnvCall(call: () => unknown, label: string): EnvCall {
  const result = Promise.resolve()
    .then(call)
    .catch((cause: unknown) => {
      throw isE2EError(cause) && cause.category !== 'test' ? cause : new ConfigurationError('INVALID_CONFIG', `${label}.env threw: ${errorMessage(cause)}`, { cause });
    });

  const entry: EnvCall = { result, startedAt: Date.now() };

  const settle = (): void => {
    entry.settledAt = Date.now();
  };

  void result.then(settle, settle);

  return entry;
}

async function commandEnvs(
  targets: readonly ResolvedTarget[],
  services: (target: ResolvedTarget) => Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, Readonly<Record<string, string>>> | undefined> {
  const calls = new Map<unknown, Map<object, EnvCall>>();
  const envs = new Map<string, Readonly<Record<string, string>>>();

  for (const target of targets) {
    if (signal.aborted) {
      return undefined;
    }

    const { command, readyUrl, base } = target.app;
    const env = command?.env;

    if (command === undefined || readyUrl === undefined || typeof env !== 'function') {
      continue;
    }

    const label = `target "${target.name}" app.command`;
    const values = services(target);
    const byServices = calls.get(env) ?? new Map<object, EnvCall>();
    const call = byServices.get(values) ?? startEnvCall(() => env({ services: values }), label);

    byServices.set(values, call);
    calls.set(env, byServices);

    const timeoutMs = command.startupTimeout ?? DEFAULT_STARTUP_TIMEOUT_MS;
    const waiting = new AbortController();
    let outcome: { readonly value: unknown } | { readonly cause: unknown } | typeof STOPPED;

    try {
      outcome = await Promise.race([
        call.result.then((value) => ({ value }), (cause: unknown) => ({ cause })),
        sleep(Math.max(0, call.startedAt + timeoutMs - Date.now()), AbortSignal.any([signal, waiting.signal]))
          .catch(() => undefined)
          .then((): typeof STOPPED => STOPPED),
      ]);
    } finally {
      waiting.abort();
    }

    if (signal.aborted) {
      return undefined;
    }

    if (outcome === STOPPED || (call.settledAt !== undefined && call.settledAt - call.startedAt > timeoutMs)) {
      throw new InfrastructureError('APP_UNREACHABLE', `${label}.env didn't return within ${timeoutMs} ms`);
    }

    if ('cause' in outcome) {
      throw outcome.cause;
    }

    envs.set(target.name, returnedEnv(outcome.value, label, base === undefined ? undefined : portOf(base)));
  }

  return envs;
}
