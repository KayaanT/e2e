import { runHook, type SuiteHookRunner } from '../../src/run/realm.ts';

export function plainSuiteHooks(platform = 'web'): SuiteHookRunner {
  return {
    run: (hook, timeoutMs) => runHook(`${hook.kind} hook`, () => hook.fn({ platform }), timeoutMs),
  };
}
