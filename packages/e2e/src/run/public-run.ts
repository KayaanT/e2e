import { AsyncResource } from 'node:async_hooks';
import path from 'node:path';
import { packageVersion } from '@e2e-dev/core/lib/internal/package-version';
import { runsFromCheckout } from '../telemetry/checkout.ts';
import { runCompletedEvent } from '../telemetry/events.ts';
import { Telemetry } from '../telemetry/telemetry.ts';
import type { E2EConfig, Report } from '../run-types.ts';
import type { RunEventSink, RunExitCode, RunStatus } from './events.ts';
import { withProcessOutput, type RunnerOutput } from './process-output.ts';
import { reserveSuiteRun } from './public-ownership.ts';
import { processSecrets } from '@e2e-dev/core/lib/run/secrecy';
import {
  run as execute,
  toSelectionRunOptions,
  type ListOptions,
  type RunOptions as InternalRunOptions,
  type RunOutcome,
} from './runner.ts';

/** Options for executing a suite through the public runner API. */
export type SuiteRunOptions = ListOptions & Pick<InternalRunOptions, 'interruptSignal' | 'onEvent'>;

/** The completed run's report and output paths, without live engine or configuration handles. */
export interface RunResult {
  readonly exitCode: RunExitCode;
  readonly status: RunStatus;
  readonly report: Report;
  readonly reportPath: string | undefined;
  readonly aiTracePath: string | undefined;
}

interface CallerOptions {
  readonly cwd?: string | undefined;
  readonly config?: string | E2EConfig | undefined;
  readonly interruptSignal?: AbortSignal | undefined;
  readonly onEvent?: RunEventSink | undefined;
}

interface OwnedRunOptions {
  readonly quiet: true;
  readonly processOutput: RunnerOutput;
  readonly interruptSignal: AbortSignal | undefined;
  readonly onEvent: RunEventSink | undefined;
}

/** Executes a suite without exiting the caller; await its cleanup before starting another run. */
export async function runSuite(options: SuiteRunOptions = {}): Promise<RunResult> {
  const outcome = await ownedRun('runner.run', options, (owned) =>
    execute({
      ...toSelectionRunOptions(options),
      ...owned,
    }),
  );
  return runResult(outcome);
}

export async function ownedRun<T extends RunOutcome>(
  command: string,
  caller: CallerOptions,
  start: (owned: OwnedRunOptions) => Promise<T>,
): Promise<T> {
  const release = reserveSuiteRun();
  try {
    const telemetry = new Telemetry({
      version: packageVersion(import.meta.url, '../../package.json', '0.0.0'),
      checkout: runsFromCheckout(import.meta.url),
      cwd: path.resolve(caller.cwd ?? process.cwd()),
    });
    telemetry.notice();
    if (typeof caller.config === 'object') telemetry.applyConfig({ telemetry: caller.config.telemetry !== false });
    const stopFollowingConfigs = telemetry.followConfigs();
    const onEvent = caller.onEvent === undefined ? undefined : AsyncResource.bind(caller.onEvent);
    const outcome = await withProcessOutput(processSecrets, async (processOutput) => {
      const interrupt = ownedInterrupt(caller.interruptSignal);
      try {
        return await start({ quiet: true, processOutput, interruptSignal: interrupt.signal, onEvent });
      } finally {
        interrupt.dispose();
      }
    }).finally(stopFollowingConfigs);
    telemetry.record(runCompletedEvent(outcome.report, { command, flags: [], config: outcome.config }));
    void telemetry.flush();
    return outcome;
  } finally {
    release();
  }
}

export function runResult(outcome: RunOutcome): RunResult {
  const { exitCode, status, report, reportPath, aiTracePath } = outcome;
  return { exitCode, status, report, reportPath, aiTracePath };
}

function ownedInterrupt(signal: AbortSignal | undefined): { signal: AbortSignal | undefined; dispose(): void } {
  if (signal === undefined) return { signal: undefined, dispose: () => undefined };
  const controller = new AbortController();
  const abort = AsyncResource.bind(() => controller.abort(signal.reason));
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, { once: true });
  return { signal: controller.signal, dispose: () => signal.removeEventListener('abort', abort) };
}
