import { createRequire } from 'node:module';
import { ConfigurationError } from '@e2e-dev/core/engine';
import type { test as RunnerTest } from 'e2e';

type Test = typeof RunnerTest;

const ownRequire = createRequire(import.meta.url);

export function runnerTest(): Test {
  try {
    ownRequire.resolve('e2e');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'MODULE_NOT_FOUND' && (error as Error).message.startsWith("Cannot find module 'e2e'")) return missingRunner();
    throw error;
  }
  return (ownRequire('e2e') as { test: Test }).test;
}

function missingRunner(): Test {
  const fail = (): never => {
    throw new ConfigurationError(
      'RUNNER_NOT_INSTALLED',
      "`test` from '@e2e-dev/electron' needs e2e, the test runner, which is not installed. Install e2e to write tests, or import electron() from '@e2e-dev/electron/engine' to drive an Electron app with @e2e-dev/core.",
    );
  };
  // oxlint-disable-next-line e2e/no-chained-type-assertions -- the proxy answers every call and member of `test`, so it has its shape by construction
  const missing = new Proxy(fail, {
    get: (target, key): unknown => {
      if (key === 'extend') return () => missing;
      return typeof key === 'string' && !Reflect.has(target, key) ? fail : Reflect.get(target, key);
    },
  }) as unknown as Test;
  return missing;
}
