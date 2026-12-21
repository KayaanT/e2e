import type { BrowserContext, CDPSession, ConsoleMessage, Frame, Page, Response } from 'playwright-core';
import type { EngineEvent, LogLevel, LogLocation } from '@e2e-dev/core/engine';
import type { BrowserName } from './browser-connection.ts';

const CONSOLE_LEVELS: Readonly<Record<string, LogLevel>> = {
  error: 'error',
  assert: 'error',
  warning: 'warning',
  debug: 'debug',
  trace: 'debug',
  verbose: 'debug',
};

export interface PageScreen {
  readonly id: string;
  readonly first: boolean;
}

const HELD_LOG_LIMIT = 500;

const HELD_LOG_CHARS = 1_048_576;

type PageLogKind = 'pageError' | 'errorOrWarning' | 'infoOrDebug';

export function pageLogSize(event: Extract<EngineEvent, { type: 'console' | 'pageError' }>): { kind: PageLogKind; chars: number } {
  if (event.type === 'pageError') {
    const { error } = event;
    const details = error === undefined ? 0 : error.name.length + error.message.length + error.stack.length;
    return { kind: 'pageError', chars: (event.text?.length ?? 0) + details };
  }
  const kind = event.level === 'error' || event.level === 'warning' ? 'errorOrWarning' : 'infoOrDebug';
  return { kind, chars: event.text.length + (event.location?.url.length ?? 0) };
}

type DeliverLog = (screen: PageScreen | undefined) => void;

const NO_PLACE = new Set(['about:blank', 'about:srcdoc']);

export interface NavigationLog {
  readonly ownNavigation: (page: Page) => boolean;
  readonly testPage: () => Page | undefined;
  readonly leftOut: (page: Page) => boolean;
  readonly withScreen: (page: Page, kind: PageLogKind, chars: number, deliver: DeliverLog) => void;
}

export class PageLogTracker {
  private readonly screens = new WeakMap<Page, PageScreen>();
  private readonly held = new WeakMap<Page, { readonly kind: PageLogKind; readonly chars: number; readonly deliver: DeliverLog }[]>();
  private readonly foreign = new WeakSet<Page>();
  private readonly foreignTargets = new Set<string>();
  private readonly earlier = new WeakSet<Page>();
  private earlierTarget: string | undefined;
  private readonly unclaimed: (page: Page) => boolean;

  constructor(unclaimed: (page: Page) => boolean) {
    this.unclaimed = unclaimed;
  }

  withScreen(page: Page, kind: PageLogKind, chars: number, deliver: DeliverLog): void {
    if (this.earlier.has(page)) return;
    const held = this.held.get(page);
    if (held !== undefined) {
      held.push({ kind, chars, deliver });
      const same = held.filter((each) => each.kind === kind);
      let count = same.length;
      let total = same.reduce((sum, each) => sum + each.chars, 0);
      for (const oldest of same) {
        if (count === 1 || (count <= HELD_LOG_LIMIT && total <= HELD_LOG_CHARS)) break;
        held.splice(held.indexOf(oldest), 1);
        count -= 1;
        total -= oldest.chars;
      }

      return;
    }
    if (!this.foreign.has(page)) deliver(this.screens.get(page));
  }

  hold(page: Page): void {
    if (this.held.has(page) || this.screens.has(page) || this.foreign.has(page)) return;
    this.held.set(page, []);
    page.once('close', () => {
      if (this.unclaimed(page)) {
        this.foreign.add(page);
        this.held.delete(page);
        return;
      }

      this.release(page);
    });
  }

  assign(page: Page, screen: PageScreen): void {
    this.screens.set(page, screen);
    this.release(page);
  }

  release(page: Page): void {
    const held = this.held.get(page);
    if (held === undefined) return;
    this.held.delete(page);
    const screen = this.screens.get(page);
    for (const { deliver } of held) deliver(screen);
  }

  ignore(page: Page, targetId: string): void {
    this.foreign.add(page);
    this.held.delete(page);
    this.foreignTargets.add(targetId);
  }

  leaveOutUntilTaken(page: Page, targetId: string): void {
    this.earlier.add(page);
    this.earlierTarget = targetId;
  }

  isForeignTarget(targetId: string): boolean {
    return this.foreignTargets.has(targetId);
  }

  isLeftOut(page: Page): boolean {
    return this.foreign.has(page) || this.earlier.has(page);
  }

  isEarlierTarget(targetId: string): boolean {
    return targetId === this.earlierTarget;
  }

  isLeftOutUntilTaken(page: Page): boolean {
    return this.earlier.has(page);
  }

  take(page: Page): void {
    this.earlier.delete(page);
    this.earlierTarget = undefined;
    this.hold(page);
  }

  remap(from: Page, to: Page): void {
    const screen = this.screens.get(from);
    if (screen !== undefined) this.screens.set(to, screen);
  }

  reconnected(page: Page, targetId: string, unowned: boolean): void {
    if (this.foreignTargets.has(targetId)) {
      this.foreign.add(page);
    } else if (targetId === this.earlierTarget) {
      this.earlier.add(page);
    } else if (unowned) {
      this.foreign.add(page);
      this.foreignTargets.add(targetId);
    } else {
      this.release(page);
      return;
    }
    this.held.delete(page);
  }
}

const LOAD_ECHO = 'Failed to load resource:';

function isCancelled(errorText: string): boolean {
  return errorText === 'net::ERR_ABORTED' || errorText === 'NS_BINDING_ABORTED' || errorText.includes('cancelled');
}

const THROWN_VALUE_WAIT_MS = 1_000;

const MAX_HELD_THROWS = 100;

interface HeldThrow {
  readonly name: string;
  readonly message: string;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface ThrownValueSessions {
  offline: boolean;
  readonly sessions: Map<CDPSession, Page>;
}

const thrownValueSessions = new WeakMap<BrowserContext, ThrownValueSessions>();

function sessionsOf(context: BrowserContext): ThrownValueSessions {
  let record = thrownValueSessions.get(context);
  if (record === undefined) {
    record = { offline: false, sessions: new Map() };
    thrownValueSessions.set(context, record);
  }

  return record;
}

async function emulateNetwork(session: CDPSession, page: Page, offline: boolean): Promise<void> {
  try {
    await session.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  } catch (cause) {
    if (!page.isClosed()) {
      throw cause;
    }
  }
}

export async function setContextOffline(context: BrowserContext, offline: boolean): Promise<void> {
  const record = sessionsOf(context);
  record.offline = offline;
  await context.setOffline(offline);
  await Promise.all(Array.from(record.sessions, ([session, page]) => emulateNetwork(session, page, offline)));
}

export function installAppLog(context: BrowserContext, emit: (event: EngineEvent) => void, navigation: NavigationLog, browserName: BrowserName): void {
  const report = (event: EngineEvent): void => {
    try {
      emit(event);
    } catch {
    }
  };
  const went = (line: string): void => report({ type: 'navigation', line });
  const reportFrom = (page: Page | null, event: Extract<EngineEvent, { type: 'console' | 'pageError' }>): void => {
    if (page === null) {
      report(event);
      return;
    }
    const { kind, chars } = pageLogSize(event);
    navigation.withScreen(page, kind, chars, (known) => {
      report(known === undefined ? event : { ...event, screenId: known.id, ...(known.first ? { firstScreen: true } : {}) });
    });
  };
  context.on('console', (message) => {
    const text = message.text();
    if (text.trim() === '' || (text.startsWith(LOAD_ECHO) && message.args().length === 0)) return;
    const location = consoleLocation(message);
    reportFrom(message.page(), {
      type: 'console',
      level: CONSOLE_LEVELS[message.type()] ?? 'info',
      text,
      ...(location === undefined ? {} : { location }),
    });
  });
  const thrown = new Map<Page, HeldThrow[]>();
  const valueSessions = new Map<Page, CDPSession>();
  const release = (page: Page, held: HeldThrow, text: string | undefined): void => {
    clearTimeout(held.timer);
    const list = thrown.get(page);
    list?.splice(list.indexOf(held), 1);
    reportFrom(page, { type: 'pageError', error: text === undefined ? { name: held.name, message: held.message, stack: '' } : { name: '', message: text, stack: '' } });
  };
  const readThrownValues = async (page: Page): Promise<void> => {
    thrown.set(page, []);
    const stopHolding = (): void => {
      const held = thrown.get(page) ?? [];
      thrown.delete(page);
      valueSessions.delete(page);
      for (const each of held) release(page, each, undefined);
    };
    page.once('close', stopHolding);
    let session: CDPSession;
    try {
      session = await context.newCDPSession(page);
      session.on('Runtime.exceptionThrown', ({ exceptionDetails: { exception } }) => {
        if (exception === undefined) {
          return;
        }

        const text = exception.description ?? String(exception.value);
        const colon = text.indexOf(':');
        const name = colon === -1 ? '' : text.slice(0, colon);
        const message = colon !== -1 && colon + 2 <= text.length ? text.slice(colon + 2) : text;
        const held = thrown.get(page)?.find((each) => each.name === name && each.message === message);
        if (held !== undefined) {
          release(page, held, exception.type === 'object' && exception.subtype === 'error' ? undefined : text);
        }
      });
      await session.send('Runtime.enable');
      if (thrown.has(page)) valueSessions.set(page, session);
    } catch (cause) {
      stopHolding();
      throw cause;
    }

    const record = sessionsOf(context);
    record.sessions.set(session, page);
    page.once('close', () => record.sessions.delete(session));
    if (record.offline) {
      await emulateNetwork(session, page, true);
    }
  };
  context.on('weberror', (webError) => {
    const { name, message, stack = '' } = webError.error();
    const page = webError.page();
    if (page !== null && navigation.leftOut(page)) {
      return;
    }

    const [line = ''] = stack.split('\n');
    if (name !== '' && line.startsWith(`${name}:`) && line[name.length + 1] !== ' ' && line.slice(name.length + 2) === message) {
      reportFrom(page, { type: 'pageError', error: { name: '', message: line, stack } });
      return;
    }

    const list = page === null || stack !== '' ? undefined : thrown.get(page);
    if (page === null || list === undefined) {
      reportFrom(page, { type: 'pageError', error: { name, message, stack } });
      return;
    }

    const [oldest] = list;
    if (oldest !== undefined && list.length >= MAX_HELD_THROWS) {
      release(page, oldest, undefined);
    }

    const held: HeldThrow = { name, message, timer: setTimeout(() => release(page, held, undefined), THROWN_VALUE_WAIT_MS) };
    list.push(held);
    valueSessions.get(page)?.send('Runtime.getIsolateId').then(() => {
      if (thrown.get(page)?.includes(held) === true) release(page, held, undefined);
    }, () => {
    });
  });
  context.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? 'failed';
    if (isCancelled(failure)) return;
    report({ type: 'network', method: request.method(), url: request.url(), error: failure });
  });
  context.on('response', (response) => {
    const status = response.status();
    if (status < 400 || isMissingFavicon(response)) return;
    const statusText = response.statusText();
    report({ type: 'network', method: response.request().method(), url: response.url(), status, ...(statusText === '' ? {} : { statusText }) });
  });
  const announced = new WeakMap<Page, string>();
  const unannounced = new WeakSet<Page>();
  const opened = (url: string): void => {
    const at = NO_PLACE.has(url) ? '' : ` at ${url}`;
    went(`the app opened a new tab${at}`);
  };
  const watch = (page: Page): void => {
    if (browserName === 'chromium') {
      readThrownValues(page).catch(() => {
      });
    }

    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame() && unannounced.has(page)) {
        if (page.url() === '') return;
        unannounced.delete(page);
        opened(page.url());
        return;
      }
      if (frame === page.mainFrame() && announced.has(page)) {
        const at = announced.get(page);
        announced.delete(page);
        if (frame.url() === at) return;
      }
      const line = navigationLine(page, frame, page !== navigation.testPage(), navigation);
      if (line !== undefined) went(line);
    });
    page.on('popup', (tab) => {
      const url = tab.url();
      if (url === '') {
        unannounced.add(tab);
        return;
      }
      announced.set(tab, url);
      opened(url);
    });
  };
  for (const page of context.pages()) watch(page);
  context.on('page', watch);
}

function navigationLine(page: Page, frame: Frame, background: boolean, navigation: NavigationLog): string | undefined {
  const url = frame.url();
  if (NO_PLACE.has(url) || url.startsWith('data:')) return undefined;
  if (frame === page.mainFrame()) {
    if (navigation.ownNavigation(page)) return undefined;
    return background ? `a background tab navigated to ${url}` : `navigated to ${url}`;
  }
  const name = frame.name();
  return `frame${name === '' ? '' : ` "${name}"`} loaded ${url}`;
}

function consoleLocation(message: ConsoleMessage): LogLocation | undefined {
  const { url, line, column } = message.location();
  if (url === '') return undefined;
  return { url, ...(line >= 0 ? { line: line + 1 } : {}), ...(column >= 0 ? { column: column + 1 } : {}) };
}

function isMissingFavicon(response: Response): boolean {
  return response.status() === 404 && new URL(response.url()).pathname === '/favicon.ico';
}
