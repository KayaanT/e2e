import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { ensurePrivateDir } from '../internal/local-socket.ts';

export { parseLine, readSocketLines } from '../internal/local-socket.ts';

export const STEP_ACTIONS = ['next', 'rest', 'stop'] as const;
export type StepAction = (typeof STEP_ACTIONS)[number];

export function isStepAction(value: string | undefined): value is StepAction {
  return (STEP_ACTIONS as readonly (string | undefined)[]).includes(value);
}

export interface StepAddress {
  readonly socket: string;
  readonly lock: string;
  readonly log: string;
}

export function stepAddress(cwd: string): StepAddress {
  const id = createHash('sha256').update(path.resolve(cwd)).digest('hex').slice(0, 16);
  const uid = process.getuid?.();
  const dir = ensurePrivateDir(path.join(os.tmpdir(), uid === undefined ? 'e2e-step' : `e2e-step-${uid}`));
  return {
    socket: process.platform === 'win32' ? String.raw`\\.\pipe\e2e-step-` + id : path.join(dir, `${id}.sock`),
    lock: path.join(dir, `${id}.lock`),
    log: path.join(dir, `${id}-${process.pid}.log`),
  };
}
