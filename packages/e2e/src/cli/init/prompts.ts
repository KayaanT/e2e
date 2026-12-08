import * as clack from '@clack/prompts';

/**
 * `@clack/core` 1.5 narrows `isCancel` to its unique cancel symbol while the
 * prompts still resolve to `Value | symbol`, so the guard alone no longer
 * removes `symbol` from a prompt result. This one does.
 */
export function isCancelled<Value>(value: Value | symbol): value is symbol {
  return clack.isCancel(value);
}
