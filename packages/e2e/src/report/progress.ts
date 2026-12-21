import type { ResultStatus } from '../run/records.ts';
import type { OutputStream } from '../run/process-output.ts';

export interface TerminalProgress {
  readonly failureTiming: 'immediate' | 'at-end';
  collected?(total: number): void;
  started?(name: string): void;
  finished(status: ResultStatus, name: string): string | undefined;
  rows?(): readonly string[];
  show?(stream: OutputStream, text: string): void;
  settle?(): void;
}
