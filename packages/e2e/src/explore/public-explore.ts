import type { ReportExplore } from '../report/build.ts';
import type { RunEventSink } from '../run/events.ts';
import { ownedRun, runResult, type RunResult } from '../run/public-run.ts';
import { toSelectionRunOptions } from '../run/runner.ts';
import type { E2EConfig } from '../run-types.ts';

/** Options for one exploration through the public runner API. Recording and output settings come from the config. */
export interface ExplorationOptions {
  /** The project directory; default: the current working directory. */
  readonly cwd?: string | undefined;
  /** A config file path, or a config value in place of a file. Omit it to discover `e2e.config.ts` from `cwd`. */
  readonly config?: string | E2EConfig | undefined;
  /** What to explore, at most 2,000 characters; default: `Explore the app and find bugs`, or `Explore what this change affects and find bugs in it` with `changedSince`. */
  readonly goal?: string | undefined;
  /** The target to explore; default: the first configured. */
  readonly target?: string | undefined;
  /** The configured agent (`agents.<name>`) the exploration runs as; default: `agents.default`. */
  readonly agent?: string | undefined;
  /** A session a setup test saves: that setup runs first, and the exploration starts from the state it saved. */
  readonly session?: string | undefined;
  /** A git ref, such as `origin/main`: the exploration plans from what changed since its merge base with HEAD. */
  readonly changedSince?: string | undefined;
  /** Exploration steps, from 1 through 100; default: 8. */
  readonly maxSteps?: number | undefined;
  /** The exploration's time limit in milliseconds, from 180000 through 7200000; default: 600000. */
  readonly timeoutMs?: number | undefined;
  /** Abort to interrupt the exploration; its teardown runs before the call resolves. */
  readonly interruptSignal?: AbortSignal | undefined;
  /**
   * Typed progress: the run's events, an `explore` event for each planning
   * decision, step, and finding, and the notices decided before the run as
   * `run` notices. Must not block; a throwing or rejecting sink is disabled
   * without failing the run.
   */
  readonly onEvent?: RunEventSink | undefined;
}

/** The completed exploration: the run's result and the record of what it explored and found. */
export interface ExplorationResult extends RunResult {
  readonly explore: ReportExplore;
}

export async function runExploration(options: ExplorationOptions = {}): Promise<ExplorationResult> {
  const { configPath, rawConfig } = toSelectionRunOptions({ config: options.config });
  const outcome = await ownedRun('runner.explore', options, async (owned) => {
    const { explore } = await import('./index.ts');
    return explore({
      cwd: options.cwd,
      configPath,
      rawConfig,
      goal: options.goal,
      target: options.target,
      agent: options.agent,
      session: options.session,
      changedSince: options.changedSince,
      maxSteps: options.maxSteps,
      timeoutMs: options.timeoutMs,
      ...owned,
    });
  });
  return { ...runResult(outcome), explore: outcome.explore };
}
