import { classifyError, E2EError, TestError } from '@e2e-dev/core/lib/internal/errors';
import { currentAttempt } from './attempt.ts';

export class SoftFailures {
  private readonly failures: E2EError[] = [];
  private open = true;

  keep(error: E2EError): boolean {
    if (!this.open) return false;
    this.failures.push(error);
    return true;
  }

  close(redact: (text: string) => string): TestError | undefined {
    this.open = false;
    const failures = this.failures.splice(0);
    const [first] = failures;
    if (first === undefined) return undefined;
    const count = failures.length;
    const lines = [
      `${count} soft assertion${count === 1 ? '' : 's'} failed`,
      ...failures.map((failure, i) => `${i + 1}. ${redact(failure.message).split('\n').join('\n   ')}`),
    ];
    const error = new TestError('ASSERTION_FAILED', lines.join('\n'));
    const origin = first.cause instanceof Error && first.cause.stack !== undefined ? first.cause : first;
    if (origin.stack !== undefined) error.stack = [`${error.name}: ${error.message}`, ...framesOf(origin, redact)].join('\n');
    return error;
  }
}

function keepOrThrow(error: unknown, soft: SoftFailures | undefined): void {
  const classified = classifyError(error);
  if (classified.code !== 'ASSERTION_FAILED' || soft?.keep(classified) !== true) throw error;
}

const CHAINS: ReadonlySet<string | symbol> = new Set(['not', 'resolves', 'rejects']);

export function soften<E extends object>(expectation: E): E {
  return new Proxy(expectation, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (CHAINS.has(key) && typeof value === 'object' && value !== null) return soften(value);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        const soft = currentAttempt()?.soft;
        let result: unknown;
        try {
          result = (value as (...args: unknown[]) => unknown).apply(target, args);
        } catch (error) {
          keepOrThrow(error, soft);
          return undefined;
        }
        if (result instanceof Promise) return result.catch((error: unknown) => keepOrThrow(error, soft));
        return result;
      };
    },
  });
}

function framesOf(error: Error, redact: (text: string) => string): string[] {
  const stack = error.stack ?? '';
  const header = error.message === '' ? error.name : `${error.name}: ${error.message}`;
  if (stack === header) return [];
  if (stack.startsWith(`${header}\n`)) return stack.slice(header.length + 1).split('\n');
  return redact(stack).split('\n').filter((line) => /^\s+at\s/.test(line));
}
