import { types } from 'node:util';
import { TestError } from '@e2e-dev/core/lib/internal/errors';
import { isPromiseLike } from './promise-like.ts';

export function readCondition(api: string, condition: unknown, refuse: (message: string) => Error): boolean {
  if (isPromiseLike(condition)) {
    if (types.isPromise(condition)) condition.catch(() => undefined);
    throw refuse(`${api} got a Promise as its condition; await it before the call`);
  }
  return Boolean(condition);
}

export function readRunningCondition(api: string, condition: unknown): boolean {
  const refuse = (message: string): TestError => new TestError('INVALID_ARGUMENT', message);
  if (typeof condition === 'function') {
    throw refuse(`${api} got a function as its condition; call it and pass the result`);
  }
  return readCondition(api, condition, refuse);
}
