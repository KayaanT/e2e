import { AsyncLocalStorage } from 'node:async_hooks';
import type { StepRecord } from '../run/steps.ts';

interface Attribution {
  readonly test: string;
  readonly testId: string;
  readonly target: string;
  readonly agent: string;
  readonly attempt: number;
  readonly api?: string;
  readonly label?: string;
}

interface Verdict {
  readonly status: string;
  readonly error?: { readonly code: string; readonly message: string };
}

interface ActiveScope {
  readonly scope: Attribution;
  readonly parent?: ActiveScope;
  readonly startMs: number;
  endMs?: number;
  verdict?: Verdict;
}

export const scopeStorage = new AsyncLocalStorage<ActiveScope>();

export async function withAiTraceScope<T extends Verdict>(
  scope: Attribution,
  work: () => Promise<T>,
): Promise<T> {
  const active: ActiveScope = { scope, startMs: Date.now() };
  try {
    const result = await scopeStorage.run(active, work);
    active.verdict = result;
    return result;
  } catch (error) {
    active.verdict = { status: 'failed' };
    throw error;
  } finally {
    active.endMs = Date.now();
  }
}

export function withAiTraceStep<T>(
  record: Pick<StepRecord, 'api' | 'label' | 'status' | 'error'>,
  work: () => Promise<T>,
): Promise<T> {
  const parent = scopeStorage.getStore();
  if (!parent) return work();
  const active: ActiveScope = {
    parent: parent.parent ?? parent,
    scope: { ...parent.scope, api: record.api, label: record.label },
    startMs: Date.now(),
    verdict: record,
  };
  const end = (): void => {
    active.endMs = Date.now();
  };
  let pending: Promise<T>;
  try {
    pending = scopeStorage.run(active, work);
  } catch (cause) {
    end();
    return Promise.reject(cause);
  }
  return pending.then(
    (value) => {
      end();
      return value;
    },
    (cause: unknown) => {
      end();
      throw cause;
    },
  );
}
