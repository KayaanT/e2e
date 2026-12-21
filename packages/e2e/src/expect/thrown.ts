import { types } from 'node:util';
import { reportedCause, TestError } from '@e2e-dev/core/lib/internal/errors';
import { testPattern } from '@e2e-dev/core/lib/internal/regexp';
import type { ThrowExpectation } from '../types/expect.ts';
import { format, isError } from './format.ts';
import { collectionEquality } from './collection-equality.ts';
import { vitestExpect } from './vitest-expect.ts';

function messageOf(value: unknown): string {
  const message = (value as { message?: unknown } | null | undefined)?.message;
  if (typeof message === 'string') return message;
  return typeof value === 'object' && value !== null ? format(value) : String(value);
}

type Messaged = { readonly message: string; readonly cause?: unknown };

function hasMessage(value: unknown): value is Messaged {
  return typeof value === 'object' && value !== null && typeof (value as { message?: unknown }).message === 'string';
}

function sameError(wanted: Messaged, got: Messaged): boolean {
  const compared = new Map<unknown, Set<unknown>>();
  for (;;) {
    if (wanted.message !== got.message) return false;
    const [wantedCause, gotCause] = [wanted.cause, got.cause];
    if (wantedCause == null || gotCause == null) return wantedCause == null && gotCause == null;
    if (!isError(wantedCause) || !isError(gotCause)) {
      const { equals, iterableEquality } = vitestExpect();
      return equals(wantedCause, gotCause, [collectionEquality, iterableEquality]);
    }
    const against = compared.get(wantedCause) ?? new Set();
    if (against.has(gotCause)) return true;
    compared.set(wantedCause, against.add(gotCause));
    [wanted, got] = [wantedCause, gotCause];
  }
}

function requireClass(matcher: string, expected: unknown): asserts expected is abstract new (...args: never[]) => unknown {
  if (typeof expected === 'function') {
    const hook = (expected as { [Symbol.hasInstance]?: unknown })[Symbol.hasInstance];
    if (typeof hook === 'function' && hook !== Function.prototype[Symbol.hasInstance]) return;
    if (hook != null && typeof hook !== 'function') throw new TestError('INVALID_ARGUMENT', `${matcher} takes a class, got ${format(expected)}`);
    try {
      Function.prototype[Symbol.hasInstance].call(expected, {});
      return;
    } catch {
    }
  }
  throw new TestError('INVALID_ARGUMENT', `${matcher} takes a class, got ${format(expected)}`);
}

export function isInstance(matcher: string, value: unknown, expected: unknown): boolean {
  requireClass(matcher, expected);
  return value instanceof expected;
}

export function describeExpected(expected: ThrowExpectation | undefined): string {
  if (expected === undefined) return '';
  if (typeof expected === 'string') return ` an error with a message containing ${format(expected)}`;
  if (types.isRegExp(expected)) return ` an error with a message matching ${format(expected)}`;
  if (typeof expected === 'function') {
    requireClass('toThrow', expected);
    return ` an instance of ${expected.name || 'the class'}`;
  }
  if (vitestExpect().isAsymmetric(expected)) return ` a value matching ${format(expected)}`;
  if (hasMessage(expected)) {
    const reason = reportedCause(expected);
    const cause = reason == null ? '' : ` and the cause ${format(reason)}`;
    return ` an error with the message ${format(expected.message)}${cause}`;
  }
  throw new TestError(
    'INVALID_ARGUMENT',
    `toThrow takes a string, a RegExp, an error class, an error, or an asymmetric matcher, got ${format(expected)}`,
  );
}

export function matchesThrown(thrown: unknown, expected: ThrowExpectation | undefined): boolean {
  if (expected === undefined) return true;
  if (typeof expected === 'string') return messageOf(thrown).includes(expected);
  if (types.isRegExp(expected)) return testPattern(expected.source, expected.flags, messageOf(thrown));
  if (typeof expected === 'function') return isInstance('toThrow', thrown, expected);
  const { isAsymmetric, iterableEquality } = vitestExpect();
  if (isAsymmetric(expected)) return expected.asymmetricMatch(thrown, [collectionEquality, iterableEquality]);
  return hasMessage(expected) && sameError(expected, hasMessage(thrown) ? thrown : { message: messageOf(thrown) });
}
