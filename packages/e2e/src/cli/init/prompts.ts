import * as clack from '@clack/prompts';

export function isCancelled(value: unknown): value is symbol {
  return clack.isCancel(value);
}
