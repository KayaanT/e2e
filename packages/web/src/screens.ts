import type { Page } from 'playwright-core';
import { Deadline, withTimeout, type EngineCall, type EngineScreen, type EngineScreens } from '@e2e-dev/core/engine';
import { NO_PAGE_OPEN } from './tab-target.ts';
import { readTab } from './page-reads.ts';
import type { AttemptSession, AttemptTab } from './attempt-session.ts';
import { invalidState, isNavigationRace, isPwTimeout } from './support.ts';
import type { PlaywrightSurface } from './surface.ts';

const TITLE_MS = 1_000;

async function titleOf(page: Page, operation: EngineCall): Promise<string> {
  const deadline = new Deadline(Math.min(TITLE_MS, operation.timeoutMs));
  const unanswered = new Error('the tab did not say its title in time');
  const read = async (): Promise<string> => {
    for (;;) {
      try {
        return await page.title();
      } catch (cause) {
        if (page.isClosed() || isPwTimeout(cause) || !isNavigationRace(cause) || operation.signal.aborted) throw cause;
        if (deadline.expired()) throw unanswered;
      }
    }
  };
  return await withTimeout(read(), Math.max(1, deadline.remaining()), () => unanswered).catch((cause: unknown) => (cause === unanswered ? '' : Promise.reject(cause)));
}

async function describe(session: AttemptSession, tab: AttemptTab, operation: EngineCall): Promise<EngineScreen> {
  const id = session.idOf(tab);
  const title = await titleOf(tab.page, operation);
  return { id, title, location: tab.page.url() };
}

export function screensOf(surface: PlaywrightSurface): Required<EngineScreens> {
  return {
    url: (call) => readTab(surface, call, 'url'),
    title: (call) => readTab(surface, call, 'title'),
    list: (call) => surface.guard(call, 'screens', async (current) => {
      const session = surface.requireSession();
      const tabs = session.openTabs().filter((tab) => session.isOpen(tab));
      const listed = await Promise.all(tabs.map(async (tab) => {
        try {
          return await describe(session, tab, current);
        } catch (cause) {
          if (tab.page.isClosed()) return undefined;
          throw cause;
        }
      }));
      if (call.screenId !== undefined && !listed.some(Boolean)) throw invalidState(NO_PAGE_OPEN);
      return {
        screens: listed.filter((screen) => screen !== undefined),
        primaryId: listed[tabs.findIndex((tab) => session.isFirst(tab))]?.id,
        activeId: listed[tabs.findIndex((tab) => session.shownTab() === tab)]?.id,
      };
    }),
    focus: ({ id }, call) => surface.guard(call, 'screen', () => {
      const session = surface.requireSession();
      return session.showTab(session.target(id).tab);
    }),
    close: ({ id }, call) => surface.guard(call, 'screen', () => {
      const session = surface.requireSession();
      return session.closeTab(session.target(id).tab);
    }),
    open: (call) => surface.guard(call, 'screen', async (current) => {
      const session = surface.requireSession();
      const tab = await session.openTab(current.signal);
      return { id: session.idOf(tab), title: '', location: 'about:blank' };
    }),
  };
}
