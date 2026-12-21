import type { MainToWorker, WorkerToMain } from './worker/protocol.ts';

export interface UnitRunnerEvents {
  onMessage(message: WorkerToMain): void;
  onExit(detail: string, signal?: NodeJS.Signals | null): void;
}

export interface UnitRunner {
  readonly exit: Promise<void>;
  readonly alive: boolean;
  send(message: MainToWorker): void;
  kill(): void;
}

export type SpawnUnitRunner = (targetName: string, workerSlot: number, events: UnitRunnerEvents) => UnitRunner;
