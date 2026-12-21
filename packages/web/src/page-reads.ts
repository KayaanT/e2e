import {
  pollCondition,
  rejectUnknownOptions,
  TestError,
  timeoutOption,
  toTextPattern,
  waitDeadline,
  type EngineCall,
  type EngineStepFactory,
} from '@e2e-dev/core/engine';
import { urlPattern } from '@e2e-dev/dom';
import type { WebScreen } from './fixtures.ts';
import { patternLabel } from './route-pattern.ts';
import type { PlaywrightSurface } from './surface.ts';
import { invalidState, navigationStaleOr } from './support.ts';
import { NO_PAGE_OPEN } from './tab-target.ts';

type Options = { timeout?: number } | undefined;

interface BrowserSample {
  readonly matches: boolean | undefined;
  readonly observed: string;
}

async function poll(call: EngineCall, name: string, label: string, read: (call: EngineCall) => Promise<BrowserSample>): Promise<void> {
  const deadline = waitDeadline(call.timeoutMs);
  let last: BrowserSample | undefined;
  await pollCondition({
    deadline,
    signal: call.signal,
    negated: false,
    evaluate: async () => {
      last = await read({ ...call, timeoutMs: Math.max(1, deadline.remaining()) });
      return last.matches;
    },
    onTimeout: (cause) =>
      new TestError(
        'ASSERTION_FAILED',
        `${name} failed\nexpected: ${label}\nobserved: ${last?.observed ?? 'nothing'}`,
        cause === undefined ? undefined : { cause },
      ),
  });
}

export function readTab(surface: PlaywrightSurface, call: EngineCall, field: 'title' | 'url'): Promise<string> {
  return surface.guard(call, field, (operation) => {
    const session = surface.requireSession();
    if (!session.openTabs().some((tab) => session.isOpen(tab))) throw invalidState(NO_PAGE_OPEN);
    return surface.onTab(operation, async ({ page }) => field === 'title' ? page.title() : page.url());
  }, field === 'title' ? navigationStaleOr : undefined);
}

export function waitForUrlStep(
  readUrl: (call: EngineCall) => Promise<string>,
  step: EngineStepFactory,
  resolveUrl: (url: string) => string,
  watchUrl?: (call: EngineCall, seen: (url: string) => void) => () => void,
): WebScreen['waitForURL'] {
  const name = 'screen.waitForURL';
  return step<[url: string | RegExp, options?: Options], void>(
    { name, label: (pattern) => patternLabel(pattern), verifies: true, timeout: (_url, options) => timeoutOption(options) ?? 'test' },
    async (call, url, options) => {
      rejectUnknownOptions(name, options, ['timeout']);
      const { matches, label } = urlPattern(toTextPattern(url), () => resolveUrl(''));
      const polled = (pollCall: EngineCall): Promise<void> => poll(pollCall, name, `URL ${label}`, async (read) => {
        const current = await readUrl(read);
        return { matches: matches(current), observed: `URL ${current}` };
      });
      if (watchUrl === undefined) return polled(call);
      let matched!: () => void;
      const seen = new Promise<void>((resolve) => {
        matched = resolve;
      });
      const unwatch = watchUrl(call, (current) => {
        if (matches(current)) matched();
      });
      const stopPolling = new AbortController();
      const polling = polled({ ...call, signal: AbortSignal.any([call.signal, stopPolling.signal]) });
      try {
        await Promise.race([polling, seen]);
      } finally {
        unwatch();
        stopPolling.abort();
        polling.catch(() => undefined);
      }
    },
  );
}
