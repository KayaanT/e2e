import { leftWorkBehind } from '@e2e-dev/core/lib/internal/abandoned';
import { killManagedProcessGroups, stopsSettled } from '../run/managed-process.ts';
import { claimProcessOutput, type RunnerOutput } from '../run/process-output.ts';
import { processSecrets } from '@e2e-dev/core/lib/run/secrecy';

let claimed: RunnerOutput | undefined;

export function claimRunnerOutput(): RunnerOutput {
  if (claimed !== undefined) return claimed;
  const output = claimProcessOutput(processSecrets);
  process.once('exit', () => output.end());
  claimed = output;
  return output;
}

async function drainRunnerOutput(): Promise<void> {
  if (claimed !== undefined) return claimed.drain();
  await Promise.all([process.stdout, process.stderr].map((stream) => new Promise<void>((resolve) => void stream.write('', () => resolve()))));
}

export async function exitIfStopped(exit: () => void = () => process.exit()): Promise<void> {
  if (process.exitCode !== 130 && !leftWorkBehind()) return;
  await drainRunnerOutput();
  exit();
}

const EXIT_GRACE_MS = 2_000;

export function exitAfterGrace(exit: () => void = () => process.exit()): void {
  setTimeout(() => {
    void (async () => {
      await stopsSettled();
      killManagedProcessGroups();
      await drainRunnerOutput();
      exit();
    })();
  }, EXIT_GRACE_MS).unref();
}
