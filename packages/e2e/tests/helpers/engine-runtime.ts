import type { EngineErrorCode } from '@e2e-dev/core/lib/engine/index';

const builtEngineModule = '@e2e-dev/core/lib/engine/index';

const built = (await import(builtEngineModule)) as typeof import('@e2e-dev/core/lib/engine/index');

export const { ConfigurationError, defineEngine, LOCATOR_ACTION_KINDS, POINTER_ACTION_KINDS, TestError, parseKey, resolveExpression, resolveNavigationUrl, scopeScreen, customLocator } =
  built;

export function engineFailure(code: EngineErrorCode, message: string, retryable = false): InstanceType<typeof built.EngineError> {
  return new built.EngineError(code, message, { retryable });
}
