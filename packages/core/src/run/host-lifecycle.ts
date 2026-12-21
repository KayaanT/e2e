import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { classifyError, E2EError, errorMessage, serializeError, type SerializedError } from '../internal/errors.ts';
import { processSecrets } from './secrecy.ts';

export type ClosingFailure = Pick<SerializedError, 'category' | 'code' | 'message'>;

export interface HostOutput {
  readonly dir: string;
  remove(): Promise<void>;
}

export function cleanupFailure(cause: unknown): ClosingFailure {
  return serializeError(classifyError(cause), { phase: 'cleanup', redact: processSecrets.redact });
}

export async function hostOutput(given: string | undefined, warn: (message: string) => void): Promise<HostOutput> {
  const dir = given ?? await mkdtemp(path.join(os.tmpdir(), 'e2e-core-'));
  return {
    dir,
    remove: async () => {
      if (given !== undefined) return;
      try {
        await rm(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch (cause) {
        warn(processSecrets.redact(`Could not remove temporary artifacts directory "${dir}" (${errorMessage(cause)})`));
      }
    },
  };
}

export function throwClosingErrors(errors: readonly ClosingFailure[], what: string, prefix = ''): void {
  if (errors.length === 0) return;
  const thrown = errors.map((error) => new E2EError(error.category, error.code, `${prefix}${error.message}`));
  throw new AggregateError(thrown, `${what} failed: ${thrown.map((error) => error.message).join('; ')}`);
}
