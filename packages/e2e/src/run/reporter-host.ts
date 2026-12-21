import path from 'node:path';
import { leaveWorkBehind } from '@e2e-dev/core/lib/internal/abandoned';
import { errorMessage } from '@e2e-dev/core/lib/internal/errors';
import { isPromiseLike } from '../internal/promise-like.ts';
import { budgetText, withAbort } from '@e2e-dev/core/lib/internal/time';
import { builtinId } from '../report/builtin-id.ts';
import { pauseLinePrinter } from '../report/list-steps.ts';
import { writeTextReport } from '../report/write.ts';
import type { FinishedRun, ReportFile, Reporter, ReporterSummary } from '../run-types.ts';
import { createRunEventEmitter, type RunEvent, type RunEventFact, type RunEventOf, type RunEventSink, type RunEventSubscriber } from './events.ts';
import { uncaptured, writeTerminal, type RunnerOutput } from './process-output.ts';

class ReporterAbandoned extends Error {}

interface HostOptions {
  readonly processOutput: RunnerOutput | undefined;
  readonly quiet: boolean;
  readonly redact: (text: string) => string;
  readonly onEvent: RunEventSink | undefined;
  readonly timeoutMs: number;
  readonly force: AbortSignal;
}

interface ReporterHost {
  emit(fact: RunEventFact, audience?: 'viewers'): void;
  showsRun(): boolean;
  finish(finished: FinishedRun): Promise<void>;
}

function inContext<T>(reporter: Reporter, processOutput: RunnerOutput | undefined, hook: () => T, summary = false): T {
  if (processOutput === undefined) return reporter.interactive === true ? uncaptured(hook) : hook();
  if (builtinId(reporter) === 'json') return processOutput.asDocument(hook);
  if (reporter.interactive === true) return processOutput.asWritten(hook);
  return summary ? processOutput.asPrinted(hook) : hook();
}

export function hostReporters(reporters: readonly Reporter[], options: HostOptions): ReporterHost {
  const { processOutput } = options;
  const showing = new Set(reporters.filter((reporter) => reporter.interactive === true && reporter.onEvent !== undefined));
  const showsRun = (): boolean => showing.size > 0;
  const plain = plainView(showsRun, options);
  const handing = (sink: RunEventSink): RunEventSink =>
    processOutput === undefined ? sink : (event) => (event.type === 'output' ? processOutput.passThrough(() => sink(event)) : sink(event));
  const sinks: RunEventSubscriber[] = reporters.flatMap((reporter) => {
    const { onEvent } = reporter;
    if (onEvent === undefined) return [];
    return [
      {
        name: reporter.name,
        ...(reporter.interactive === true ? { viewer: true as const } : {}),
        onEvent: handing((event) => inContext(reporter, processOutput, () => onEvent.call(reporter, event))),
        onQuarantine: () => {
          if (showing.delete(reporter) && !showsRun()) plain.show();
        },
      },
    ];
  });
  const emit = createRunEventEmitter(
    [
      { name: 'runner (tracking pauses)', viewer: true, onEvent: plain.track },
      ...sinks,
      ...(options.onEvent === undefined ? [] : [{ name: 'onEvent', onEvent: handing(options.onEvent) }]),
      { name: 'runner (printing)', viewer: true, onEvent: plain.print },
    ],
    (line) => {
      const write = (): unknown => process.stderr.write(line);
      if (processOutput === undefined) write();
      else processOutput.captured(write);
    },
  );
  return { emit, showsRun, finish: (finished) => finishReporters(reporters, finished, options) };
}

export function hasFinishedRunHook(reporter: Reporter): boolean {
  return reporter.onRunFinished !== undefined || reporter.reportFiles !== undefined || reporter.onSummary !== undefined;
}

function plainView(showsRun: () => boolean, { processOutput, quiet, redact }: HostOptions): { track(event: RunEvent): void; print(event: RunEvent): void; show(): void } {
  let waiting: RunEventOf<'paused'> | undefined;
  const printPause = pauseLinePrinter((line) => writeTerminal('stderr', `${redact(line)}\n`));
  const show = (): void => {
    if (!showsRun()) printPause(waiting);
  };
  return {
    track(event) {
      if (event.type === 'paused') waiting = event;
      else if (event.type === 'resumed') waiting = undefined;
    },
    print(event) {
      if (event.type === 'paused' || event.type === 'resumed') show();
      else if (event.type === 'output' && !showsRun() && (event.target === undefined || !quiet)) processOutput?.print(event.stream, event.text);
    },
    show,
  };
}

const FORCED_GRACE_MS = 5_000;

export async function finishReporters(reporters: readonly Reporter[], finished: FinishedRun, { timeoutMs, force, processOutput }: Pick<HostOptions, 'timeoutMs' | 'force' | 'processOutput'>): Promise<void> {
  const say = (reporter: Reporter, detail: string): void => {
    process.stderr.write(`e2e: reporter "${reporter.name}" ${detail}\n`);
  };
  const budget = budgetText(timeoutMs);
  const forced = 'abandoned: the run was forced to stop';
  const graceOver = new AbortController();
  let graceTimer: NodeJS.Timeout | undefined;
  const startGrace = (): void => {
    graceTimer = setTimeout(() => graceOver.abort(), FORCED_GRACE_MS);
  };
  if (force.aborted) startGrace();
  else force.addEventListener('abort', startGrace, { once: true });

  const bounded = async <T,>(reporter: Reporter, cutByForce: boolean, call: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> => {
    const abandon = new AbortController();
    const timer = setTimeout(() => abandon.abort(new ReporterAbandoned(`did not finish within ${budget}`)), timeoutMs);
    const onGraceOver = (): void => abandon.abort(new ReporterAbandoned(forced));
    if (cutByForce) {
      if (graceOver.signal.aborted) onGraceOver();
      else graceOver.signal.addEventListener('abort', onGraceOver, { once: true });
    }
    try {
      return await withAbort(() => call(abandon.signal), abandon.signal, () => abandon.signal.reason as ReporterAbandoned);
    } catch (cause) {
      if (cause instanceof ReporterAbandoned) leaveWorkBehind();
      say(reporter, cause instanceof ReporterAbandoned ? cause.message : `failed: ${errorMessage(cause)}`);
      return undefined;
    } finally {
      clearTimeout(timer);
      graceOver.signal.removeEventListener('abort', onGraceOver);
    }
  };

  const fileRows = await Promise.all(
    reporters.map(async (reporter): Promise<ReporterSummary> => {
      const { reportFiles } = reporter;
      if (reportFiles === undefined) return [];
      const files = await bounded(reporter, true, async (signal) => inContext(reporter, processOutput, () => reportFiles.call(reporter, finished, signal)));
      if (files === undefined) return [];
      if (!Array.isArray(files) || !files.every(isReportFile)) {
        say(reporter, 'returned something other than report files; wrote none');
        return [];
      }
      return writeReportFiles(reporter, files, finished, say);
    }),
  );

  const finishedRows = await Promise.all(
    reporters.map(async (reporter): Promise<ReporterSummary> => {
      const { onRunFinished } = reporter;
      if (onRunFinished === undefined) return [];
      const result: unknown = await bounded(reporter, reporter.interactive !== true, (signal) => Promise.resolve(inContext(reporter, processOutput, () => onRunFinished.call(reporter, finished, signal))));
      if (result === undefined) return [];
      if (!Array.isArray(result)) {
        say(reporter, 'returned something other than summary rows; dropped');
        return [];
      }
      const rows = result.filter(isSummaryRow);
      const dropped = result.length - rows.length;
      if (dropped > 0) say(reporter, `returned ${dropped} row(s) without a label and text; dropped`);
      return rows;
    }),
  );

  clearTimeout(graceTimer);
  force.removeEventListener('abort', startGrace);

  const rows = fileRows.flatMap((files, index) => [...files, ...(finishedRows[index] ?? [])]);
  for (const reporter of reporters) {
    if (reporter.onSummary === undefined) continue;
    const broke = (cause: unknown): void => say(reporter, `threw in onSummary: ${errorMessage(cause)}`);
    try {
      const result = inContext(reporter, processOutput, () => {
        const value: unknown = reporter.onSummary?.(rows, finished);
        return isPromiseLike(value) ? Promise.resolve(value) : undefined;
      }, true);
      result?.catch(broke);
    } catch (cause) {
      broke(cause);
    }
  }
}

async function writeReportFiles(
  reporter: Reporter,
  files: readonly ReportFile[],
  finished: FinishedRun,
  say: (reporter: Reporter, detail: string) => void,
): Promise<ReporterSummary> {
  const rows: { label: string; text: string }[] = [];
  for (const file of files) {
    const target = path.resolve(finished.projectRoot, file.path);
    if (finished.reportPath !== undefined && target === path.resolve(finished.reportPath)) {
      say(reporter, `cannot write ${file.path}: it is the run's report`);
      continue;
    }
    try {
      await writeTextReport(target, file.content);
    } catch (cause) {
      say(reporter, `could not write ${file.path}: ${errorMessage(cause)}`);
      continue;
    }
    if (file.label === undefined) continue;
    const shown = path.relative(finished.projectRoot, target) || target;
    rows.push({ label: file.label, text: file.note === undefined ? shown : `${shown} ${file.note}` });
  }
  return rows;
}

function isReportFile(value: unknown): value is ReportFile {
  if (typeof value !== 'object' || value === null) return false;
  const { path: file, content, label, note } = value as Record<keyof ReportFile, unknown>;
  const optionalText = (text: unknown): boolean => text === undefined || (typeof text === 'string' && text.length > 0);
  return typeof file === 'string' && file.length > 0 && typeof content === 'string' && optionalText(label) && optionalText(note);
}

function isSummaryRow(value: unknown): value is ReporterSummary[number] {
  if (typeof value !== 'object' || value === null) return false;
  const { label, text } = value as { label?: unknown; text?: unknown };
  return typeof label === 'string' && label.length > 0 && typeof text === 'string' && text.length > 0;
}

