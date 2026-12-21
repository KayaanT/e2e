import { ConfigurationError, TestError, truncateUtf8 } from '@e2e-dev/core/lib/internal/errors';
import { FIRST_UNCAUGHT, type AppLogStore } from '@e2e-dev/core/lib/run/log-stream';
import type { AppError } from '@e2e-dev/core/lib/types';
import type { ResolvedTarget } from '../config/project.ts';
import type { TestTargetPair } from '../collect/select.ts';

const QUOTED_APP_ERROR_BYTES = 240;

export function failsOnAppError(pair: Pick<TestTargetPair, 'options'>, target: Pick<ResolvedTarget, 'failOnAppError'>): boolean {
  return pair.options.failOnAppError ?? target.failOnAppError;
}

export function requireAppErrors(
  pair: Pick<TestTargetPair, 'options' | 'test'>,
  target: Pick<ResolvedTarget, 'name' | 'engine' | 'failOnAppError'>,
  session: { readonly reportsErrors: boolean },
): void {
  if (!failsOnAppError(pair, target) || session.reportsErrors) {
    return;
  }

  const where = `target "${target.name}" (engine ${target.engine.name}) reports no uncaught app errors: the handle it opened declares no errors`;
  throw new ConfigurationError(
    'UNSUPPORTED_CAPABILITY',
    pair.options.failOnAppError === true
      ? `${where}, and test "${pair.test.titlePath.join(' > ')}" in ${pair.test.file} turns failOnAppError on in its own or its group's options; turn it off there, or keep the test off this target with its targets or platforms option`
      : `${where}, and failOnAppError is on for it in the config; set failOnAppError on the targets whose engine reports errors instead, or failOnAppError: false on this one`,
  );
}

export function uncaughtAppErrorFailure(stores: readonly AppLogStore[]): TestError | undefined {
  const kept = stores.map((store) => store.uncaughtErrors());
  const count = kept.reduce((sum, each) => sum + each.count, 0);
  if (count === 0) {
    return undefined;
  }

  const quoted = kept
    .flatMap((each) => each.first)
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .slice(0, FIRST_UNCAUGHT)
    .map(quoteAppError);
  const more = count - quoted.length;
  return new TestError(
    'APP_ERROR',
    `the app threw ${count === 1 ? 'an error' : `${count} errors`} nothing caught, and failOnAppError is on: ${quoted.join('; ')}${more > 0 ? `; and ${more} more` : ''}. Read them with app.errors of the context that threw them, or set failOnAppError: false on a test that expects them`,
  );
}

function quoteAppError(error: AppError): string {
  const header = error.name === '' || error.message === '' ? error.name + error.message : `${error.name}: ${error.message}`;
  const line = header.split('\n', 1)[0] ?? '';
  const bounded = truncateUtf8(line, QUOTED_APP_ERROR_BYTES);
  return JSON.stringify(bounded === line ? line : `${bounded}...`);
}
