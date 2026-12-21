import type { ResultStatus } from '../run/records.ts';
import type { Reporter } from '../run-types.ts';
import { STATUS_WORD, terminalColumns } from './format.ts';
import { ListReporter, runView } from './list.ts';
import { clampToWidth } from './live-window.ts';
import type { TerminalProgress } from './progress.ts';

/** Options of the built-in `line` reporter. */
export interface LineReporterOptions {
  /** The terminal stream it prints to; without it, `stdout`, or `stderr` beside `json`, as the `line` id. */
  readonly stream?: 'stdout' | 'stderr';
}

/**
 * The built-in `line` reporter: on a terminal, one row that names the test
 * that started or finished last; elsewhere, one row per finished test. A
 * failure prints when its result arrives, and the run ends with the summary
 * the `list` reporter prints.
 */
export function line(options: LineReporterOptions = {}): Reporter {
  const stream = options.stream ?? 'stdout';
  return runView('line', stream, options.stream === undefined, (output) => new ListReporter(output, { live: process[stream].isTTY === true, progress: new LineProgress() }));
}

export class LineProgress implements TerminalProgress {
  readonly failureTiming = 'immediate';
  private total: number | undefined;
  private done = 0;
  private row: { readonly test: string; readonly state: string } | undefined;

  collected(total: number): void {
    this.total = total;
  }

  started(name: string): void {
    this.row = { test: this.counted(name), state: ' (running)' };
  }

  finished(status: ResultStatus, name: string): string {
    this.done += 1;
    this.row = { test: this.counted(name), state: ` (${STATUS_WORD[status]})` };
    return this.row.test + this.row.state;
  }

  rows(): readonly string[] {
    if (this.row === undefined) return [];
    const { test, state } = this.row;
    return [clampToWidth(test, terminalColumns() - state.length - 1) + state];
  }

  private counted(name: string): string {
    return `[${this.done}/${this.total ?? '?'}] ${name}`;
  }
}
