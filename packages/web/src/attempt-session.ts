import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright-core';
import { callAborted, EngineError, FIRST_SCREEN, raceAbort, TestError, withinCleanupBudget, type EngineCall, type VideoSegment, type ViewportSize } from '@e2e-dev/core/engine';
import { PageLogTracker, setContextOffline } from './app-log.ts';
import { attachPersistent, recoveryFailed, targetIdentity, type CdpEndpointResolver, type SessionBinding, type TargetIdentity } from './cdp-recovery.ts';
import { withConnectionBudget, withOperationDeadline, type ConnectionBudget, type OperationBound } from './operation-budget.ts';
import { RefIds, RefRegistry } from './refs.ts';
import type { LeaseRecording } from './provider.ts';
import { ProviderVideo } from './provider-video.ts';
import type { WebMedia } from './media.ts';
import { invalidState, translatePwError } from './support.ts';
import { restoreStorage } from './storage-state.ts';
import { closedScreen, TabSet, type TabOrigin } from './tab-set.ts';
import { NO_PAGE_OPEN, TabTarget, type OpenPage } from './tab-target.ts';
import type { WebScreencastOptions } from './options.ts';
import { VideoRecorder, type AttemptVideo } from './video.ts';

const CLOSE_FALLBACK_MS = 60_000;

export type StorageState = Exclude<NonNullable<BrowserContextOptions['storageState']>, string>;

interface SessionOptions {
  readonly videoDir: string;
  readonly viewport: ViewportSize | null;
  readonly screencast: WebScreencastOptions;
  readonly media: WebMedia;
  readonly contextOptions: BrowserContextOptions;
  readonly acquire: (signal: AbortSignal) => Promise<Browser>;
  readonly configure: (context: BrowserContext) => Promise<void>;
  readonly clockUsed: () => boolean;
  readonly record?: ((signal: AbortSignal) => Promise<LeaseRecording>) | undefined;
  readonly persistent?: {
    readonly provision: CdpEndpointResolver;
    readonly reconnect: CdpEndpointResolver;
    readonly usedContexts?: Set<string>;
  };
}

export interface AttemptTab {
  page: Page;
  needsNavigation?: boolean;
  readonly opener: AttemptTab | undefined;
  target: TargetIdentity | undefined;
  shownAt: number;
  readonly refs: RefRegistry;
  observed: boolean;
  observing: Promise<void>;
}

type SessionState =
  | { readonly kind: 'empty' }
  | { readonly kind: 'ready'; readonly binding: SessionBinding }
  | { readonly kind: 'pending'; readonly binding: SessionBinding | undefined; readonly work: Promise<void> }
  | { readonly kind: 'failed'; readonly binding: SessionBinding | undefined; readonly error: Error }
  | { readonly kind: 'closed' };

export class AttemptSession {
  private readonly ids = new RefIds();
  private readonly lifetime = new AbortController();
  private readonly video: AttemptVideo;
  private state: SessionState = { kind: 'empty' };
  private generation = {};
  private firstPage = true;
  private requestedViewport: { readonly width: number; readonly height: number } | undefined;
  private media: WebMedia;
  private offline = false;
  private readonly emulated = new WeakMap<Page, Promise<void>>();
  private pendingPage: { readonly binding: SessionBinding; readonly signal: AbortSignal | undefined; readonly work: Promise<Page> } | undefined;
  private readonly tabs = new TabSet();
  private readonly prepared = new WeakMap<Page, { readonly viewport: object | undefined; readonly work: Promise<void> }>();
  private shown = 0;
  private tabWork: Promise<void> = Promise.resolve();
  private readonly creating = new Set<Promise<Page>>();
  private readonly ownPages = new WeakSet<Page>();
  private readonly claimed = new WeakSet<Page>();
  private readonly pageLogs = new PageLogTracker((page) => this.options.persistent !== undefined && !this.ownPages.has(page) && !this.claimed.has(page));

  constructor(private readonly options: SessionOptions) {
    this.media = options.media;
    this.video = options.record === undefined
      ? new VideoRecorder(options.videoDir, options.screencast)
      : new ProviderVideo(options.record, options.videoDir);
  }

  token(): object { return this.generation; }

  check(token: object): void {
    if (this.generation !== token || this.state.kind !== 'ready') {
      throw new EngineError('NODE_STALE', 'the connection changed while reading the screen', { retryable: true });
    }
  }

  current(): SessionBinding {
    if (this.state.kind === 'failed') throw this.state.error;
    if (this.state.kind !== 'ready') throw invalidState('no attempt connection is ready');
    return this.state.binding;
  }

  private invalidate(): void {
    this.generation = {};
    for (const tab of this.tabs.open) tab.refs.clear();
  }

  start(signal: AbortSignal): Promise<void> {
    return withConnectionBudget({ signal: AbortSignal.any([signal, this.lifetime.signal]), timeoutMs: 60_000 }, 'connection',
      (remaining) => this.transition(undefined, remaining(), async () => {
        const persistent = this.options.persistent;
        if (persistent === undefined) {
          const browser = await this.options.acquire(remaining().signal);
          remaining();
          const context = await browser.newContext(this.options.contextOptions);
          return { browser, context, page: null };
        }
        const binding = await attachPersistent(persistent.provision, remaining());
        const { usedContexts } = persistent;
        if (usedContexts === undefined) return binding;
        const contextId = binding.identity.contextId;
        if (usedContexts.has(contextId)) {
          await binding.browser.close().catch(() => undefined);
          throw recoveryFailed('cdpEndpoint reused a browser from a previous attempt; provision a fresh browser');
        }
        usedContexts.add(contextId);
        return binding;
      }));
  }

  async run<T>(
    operation: EngineCall,
    label: string,
    work: (operation: EngineCall) => Promise<T>,
    bound: OperationBound = 'deadline',
  ): Promise<T> {
    const signal = AbortSignal.any([operation.signal, this.lifetime.signal]);
    if (signal.aborted) throw callAborted(signal, label);
    if (this.state.kind === 'failed') throw this.state.error;
    const persistent = this.options.persistent;
    const reconnect = (
      this.state.kind === 'pending' || (this.state.kind === 'ready' && !this.state.binding.browser.isConnected())
    );
    const endsAt = Date.now() + operation.timeoutMs;
    if (persistent !== undefined && reconnect) {
      await withConnectionBudget({ signal, timeoutMs: operation.timeoutMs }, label, async (remaining) => {
        if (this.state.kind === 'pending') {
          await raceAbort(this.state.work, remaining().signal, 'CDP recovery');
          return;
        }
        const previous = this.current();
        for (const tab of this.tabs.open) tab.observed = false;
        await this.transition(previous, remaining(), async () => {
          if (this.options.clockUsed()) throw recoveryFailed('the page clock cannot be carried across a reconnect');
          await this.video.pageClosing();
          return attachPersistent(persistent.reconnect, remaining(), previous.identity);
        }, { recover: true });
      });
    }
    const settling = endsAt - Date.now();
    if (settling > 0) await withConnectionBudget({ signal, timeoutMs: settling }, label, () => this.tabWork);
    const left = endsAt - Date.now();
    if (left <= 0) throw new EngineError('OPERATION_TIMEOUT', `${label} timed out`, { retryable: false });
    return withOperationDeadline({ signal, timeoutMs: left }, label, (remaining) => work({ ...operation, ...remaining() }), bound);
  }

  private async transition(
    previous: SessionBinding | undefined,
    budget: ConnectionBudget,
    open: () => Promise<SessionBinding>,
    { recover, storageState }: { recover?: boolean; storageState?: StorageState | undefined } = {},
  ): Promise<void> {
    if (budget.signal.aborted) throw callAborted(budget.signal, 'connection');
    const fallback = storageState === undefined ? undefined : previous;
    if (fallback === undefined) this.invalidate();
    const running = Promise.resolve().then(async () => {
      if (budget.signal.aborted) throw callAborted(budget.signal, 'connection');
      const candidate = await open();
      const close = () => { void this.release(candidate).catch(() => undefined); };
      budget.signal.addEventListener('abort', close, { once: true });
      try {
        if (budget.signal.aborted) throw callAborted(budget.signal, 'connection');
        let opening: Page[] | undefined = [];
        candidate.context.on('page', (page) => {
          this.pageLogs.hold(page);
          if (opening === undefined) {
            this.watchPage(page);
            return;
          }
          opening.push(page);
        });
        if (storageState !== undefined) await restoreStorage(candidate.context, storageState);
        if (!recover && this.options.persistent !== undefined) await this.leaveOutEarlierTabs(candidate.context);
        if (recover) {
          for (const page of candidate.context.pages()) this.pageLogs.hold(page);
        }
        await this.options.configure(candidate.context);
        if (this.offline) await setContextOffline(candidate.context, true);
        const opened = opening;
        opening = undefined;
        for (const page of opened) {
          if (!this.pageLogs.isLeftOut(page)) this.watchPage(page);
        }
        if (recover) await this.remapTabs(candidate);
        if (recover && candidate.page !== null) {
          const size = previous?.page?.viewportSize() ?? this.requestedViewport ?? this.options.viewport;
          if (size !== null) await candidate.page.setViewportSize(size);
          await this.applyMedia(candidate.page);
          await this.emulateOnOthers(candidate.context, candidate.page, (page) => this.applyMedia(page));
          await this.video.pageOpened(candidate.page);
        }
        if (fallback !== undefined && !budget.signal.aborted) await this.video.pageClosing();
        if (budget.signal.aborted) throw callAborted(budget.signal, 'connection');
        if (this.state !== pending) throw callAborted(this.lifetime.signal, 'connection');
        if (fallback !== undefined) {
          this.invalidate();
          this.tabs.dropAll();
        }
        this.state = { kind: 'ready', binding: candidate };
      } catch (cause) {
        await this.release(candidate).catch(() => undefined);
        throw cause;
      } finally {
        budget.signal.removeEventListener('abort', close);
      }
    });
    const work = raceAbort(running, budget.signal, 'connection').catch((cause: unknown) => {
      const error = budget.signal.aborted ? callAborted(budget.signal, 'connection') : translatePwError(cause, 'connection');
      if (this.state === pending) {
        this.state = fallback === undefined ? { kind: 'failed', binding: previous, error } : { kind: 'ready', binding: fallback };
      }
      throw error;
    });
    const pending: SessionState = { kind: 'pending', binding: previous, work };
    this.state = pending;
    await work;
  }

  async ensurePage(first = false, signal?: AbortSignal): Promise<Page> {
    const binding = this.current();
    if (binding.page !== null && !binding.page.isClosed() && (!first || this.tabs.firstOpen)) return binding.page;
    if (this.pendingPage?.binding === binding && !this.pendingPage.signal?.aborted) return await this.pendingPage.work;
    const work = first && this.tabs.anyOpen ? this.openFirstTab(signal).then((tab) => tab.page) : this.openPage(binding, signal);
    const pending = { binding, signal, work };
    this.pendingPage = pending;
    try {
      return await pending.work;
    } finally {
      if (this.pendingPage === pending) this.pendingPage = undefined;
    }
  }

  private async openPage(binding: SessionBinding, signal?: AbortSignal): Promise<Page> {
    this.invalidate();
    const token = this.token();
    const page = await this.nextPage(binding.context);
    try {
      signal?.throwIfAborted();
      let identity = binding.identity;
      const size = this.requestedViewport ?? (identity === undefined ? null : this.options.viewport);
      if (size !== null) await page.setViewportSize(size);
      await (this.emulated.get(page) ?? this.applyMedia(page));
      if (identity !== undefined) identity = { ...identity, target: await targetIdentity(page) };
      this.check(token);
      signal?.throwIfAborted();
      await this.video.pageOpened(page);
      this.check(token);
      signal?.throwIfAborted();
      this.state = { kind: 'ready', binding: { ...binding, page, ...(identity === undefined ? {} : { identity }) } };
      const tab = this.adopt(page, undefined, identity?.target, 'attempt');
      tab.needsNavigation = signal !== undefined;
      tab.shownAt = ++this.shown;
      return page;
    } catch (cause) {
      await page.close().catch(() => undefined);
      throw cause;
    }
  }

  private async leaveOutEarlierTabs(context: BrowserContext): Promise<void> {
    const [initial, ...others] = context.pages().filter((page) => !page.isClosed());
    for (const page of others) {
      const identity = await openTargetIdentity(page);
      if (identity !== undefined) this.pageLogs.ignore(page, identity.targetId);
    }

    if (initial === undefined) {
      return;
    }

    const identity = await openTargetIdentity(initial);
    if (identity !== undefined) this.pageLogs.leaveOutUntilTaken(initial, identity.targetId);
  }

  private async nextPage(context: BrowserContext): Promise<Page> {
    const first = this.firstPage;
    this.firstPage = false;
    if (first && this.options.persistent !== undefined) {
      const initial = context.pages().find((page) => !page.isClosed() && this.pageLogs.isLeftOutUntilTaken(page));
      if (initial !== undefined) {
        await initial.goto('about:blank');
        this.pageLogs.take(initial);
        return initial;
      }
    }
    return this.createPage(context);
  }

  private createPage(context: BrowserContext): Promise<Page> {
    const creating = context.newPage().then((page) => {
      this.ownPages.add(page);
      return page;
    });
    this.creating.add(creating);
    creating.then(() => { this.creating.delete(creating); }, () => { this.creating.delete(creating); });
    return creating;
  }

  openTabs(): readonly AttemptTab[] {
    return this.tabs.open;
  }

  shownTab(): AttemptTab | undefined {
    const page = this.state.kind === 'ready' ? this.state.binding.page : null;
    return page === null ? undefined : this.tabs.open.find((tab) => tab.page === page);
  }

  isOpen(tab: AttemptTab): boolean {
    return this.tabs.has(tab) && !tab.page.isClosed();
  }

  isFirst(tab: AttemptTab): boolean {
    return this.tabs.isFirst(tab);
  }

  idOf(tab: AttemptTab): string {
    return this.tabs.idOf(tab);
  }

  isLeftOut(page: Page): boolean {
    return this.pageLogs.isLeftOut(page);
  }

  withScreen(...args: Parameters<PageLogTracker['withScreen']>): void {
    this.pageLogs.withScreen(...args);
  }

  target(screen: string | undefined): TabTarget {
    const shown = this.current().page;
    if (screen === undefined) {
      const tab = shown === null || shown.isClosed() ? undefined : this.shownTab();
      if (tab === undefined) throw invalidState(NO_PAGE_OPEN);
      return new TabTarget(this, tab, false);
    }
    const tab = this.tabs.named(screen);
    if (this.tabClosed(tab.page)) throw closedScreen(screen);
    if (tab.page.isClosed()) throw invalidState(NO_PAGE_OPEN);
    return new TabTarget(this, tab, true);
  }

  resolved(screen: string | undefined): { readonly target: TabTarget; readonly ready: Promise<void> | undefined } {
    const target = this.target(screen);
    return { target, ready: screen === undefined || this.shownTab() === target.tab ? undefined : this.readied(target.tab) };
  }

  async readyTarget(screen: string | undefined, options: OpenPage = {}, signal?: AbortSignal): Promise<TabTarget> {
    if (options.openPage === true && (screen === undefined || screen === FIRST_SCREEN)) await this.ensurePage(screen === FIRST_SCREEN, signal);
    const { target, ready } = this.resolved(screen);
    await ready;
    return target;
  }

  private readied(tab: AttemptTab): Promise<void> {
    const page = tab.page;
    const known = this.prepared.get(page);
    if (known !== undefined && known.viewport === this.requestedViewport) return known.work;
    const work = this.prepare(tab, this.current());
    this.prepared.set(page, { viewport: this.requestedViewport, work });
    work.catch(() => { if (this.prepared.get(page)?.work === work) this.prepared.delete(page); });
    return work;
  }

  async showTab(tab: AttemptTab): Promise<void> {
    const open = (): void => {
      if (!this.isOpen(tab)) throw new TestError('ACTION_FAILED', 'the tab is closed');
    };
    open();
    await this.inTurn(async () => {
      open();
      await this.show(tab);
    }, true);
  }

  private async openFirstTab(signal?: AbortSignal): Promise<AttemptTab> {
    const tab = await this.createTab('first', signal);
    tab.needsNavigation = true;
    const { page } = tab;
    try {
      await this.inTurn(() => this.show(tab, signal), true);
    } catch (cause) {
      if (this.shownTab() !== tab) this.tabs.drop(tab);
      await page.close().catch(() => undefined);
      await this.tabsSettled();
      throw cause;
    }
    return tab;
  }

  private async createTab(origin: TabOrigin, signal?: AbortSignal): Promise<AttemptTab> {
    const token = this.token();
    const page = await this.createPage(this.current().context);
    try {
      this.check(token);
      signal?.throwIfAborted();
      return this.adopt(page, undefined, undefined, origin);
    } catch (cause) {
      await page.close().catch(() => undefined);
      throw cause;
    }
  }

  async openTab(signal: AbortSignal): Promise<AttemptTab> {
    const page = this.current().page;
    if (page === null || page.isClosed()) throw invalidState(NO_PAGE_OPEN);
    const tab = await this.createTab('blank', signal);
    try {
      await this.readied(tab);
      signal.throwIfAborted();
      if (!this.isOpen(tab)) throw invalidState(NO_PAGE_OPEN);
    } catch (cause) {
      await tab.page.close().catch(() => undefined);
      await this.tabsSettled();
      throw cause;
    }
    return tab;
  }

  async closeTab(tab: AttemptTab): Promise<void> {
    if (!tab.page.isClosed()) await tab.page.close();
    await this.tabsSettled();
  }

  tabClosed(page: Page): boolean {
    return page.isClosed() && this.state.kind === 'ready' && this.state.binding.browser.isConnected();
  }

  tabsSettled(): Promise<void> {
    return this.tabWork;
  }

  private adopt(page: Page, opener: AttemptTab | undefined, target: TargetIdentity | undefined, origin: TabOrigin): AttemptTab {
    const tab: AttemptTab = {
      page, opener, target, shownAt: 0,
      refs: new RefRegistry(this.ids), observed: true, observing: Promise.resolve(),
    };
    this.tabs.add(tab, origin);
    this.pageLogs.assign(page, { id: this.tabs.idOf(tab), first: this.tabs.isFirst(tab) });
    this.watchTab(tab);
    return tab;
  }

  private watchTab(tab: AttemptTab): void {
    const page = tab.page;
    page.on('popup', (popup) => { this.follow(popup, tab, page); });
    page.once('close', () => { this.closed(tab, page); });
  }

  private follow(popup: Page, opener: AttemptTab, from: Page): void {
    if (opener.page !== from || !this.tabs.has(opener)) return;
    this.claimed.add(popup);
    this.join(popup, opener);
  }

  private orphaned(page: Page): void {
    const unclaimed = (): boolean => !this.ownPages.has(page) && !this.claimed.has(page);
    void Promise.allSettled(this.creating).then(() => {
      setImmediate(() => {
        if (!unclaimed()) return;
        const decide = (target: TargetIdentity): void => {
          if (!unclaimed()) return;
          if (this.state.kind === 'pending') {
            const after = (): void => { decide(target); };
            this.state.work.then(after, after);
            return;
          }

          if (target.openerId === undefined || this.pageLogs.isForeignTarget(target.openerId)) {
            if (this.options.persistent !== undefined) {
              this.pageLogs.ignore(page, target.targetId);
            } else {
              this.pageLogs.release(page);
            }
            return;
          }
          this.claimed.add(page);
          this.join(page, undefined, target);
        };
        targetIdentity(page).then(decide, () => {
          if (!unclaimed()) return;
          this.claimed.add(page);
          this.join(page, undefined);
        });
      });
    });
  }

  private join(popup: Page, opener: AttemptTab | undefined, target?: TargetIdentity): void {
    if (this.state.kind === 'pending') {
      this.state.work.then(() => { this.join(popup, opener, target); }, () => undefined);
      return;
    }
    if (this.state.kind !== 'ready' || popup.isClosed() || this.tabs.open.some((tab) => tab.page === popup)) {
      this.pageLogs.release(popup);
      return;
    }
    if (popup.url() === '') {
      const committed = (): void => {
        if (popup.url() === '') return;
        popup.off('framenavigated', committed);
        this.join(popup, opener, target);
      };
      popup.on('framenavigated', committed);
      return;
    }
    if (this.state.binding.identity !== undefined && target === undefined) {
      targetIdentity(popup).then((read) => { this.join(popup, opener, read); }, () => { this.pageLogs.release(popup); });
      return;
    }
    this.adopt(popup, opener, target, 'app');
  }

  private closed(tab: AttemptTab, page: Page): void {
    setImmediate(() => {
      const binding = this.state.kind === 'ready' ? this.state.binding : undefined;
      if (tab.page !== page || !this.tabs.has(tab) || binding === undefined || !binding.browser.isConnected()) return;
      this.tabs.drop(tab);
      if (binding.page !== page) return;
      const next = this.returnTo(tab);
      if (next === undefined) {
        this.invalidate();
        this.state = { kind: 'ready', binding: { ...binding, page: null } };
      } else {
        this.publish(binding, next);
      }
      void this.inTurn(async () => {
        await this.video.pageClosed();
        if (next === undefined || this.shownTab() !== next) return;
        if (this.requestedViewport !== undefined) await next.page.setViewportSize(this.requestedViewport);
        await this.video.pageOpened(next.page);
      });
    });
    void this.inTurn(() => new Promise<void>((resolve) => { setImmediate(() => { setImmediate(resolve); }); }));
  }

  private returnTo(closed: AttemptTab): AttemptTab | undefined {
    for (let opener = closed.opener; opener !== undefined; opener = opener.opener) {
      if (this.tabs.has(opener)) return opener;
    }
    return this.tabs.open.reduce<AttemptTab | undefined>((best, tab) => (best === undefined || tab.shownAt > best.shownAt ? tab : best), undefined);
  }

  private async prepare(tab: AttemptTab, binding: SessionBinding): Promise<void> {
    const page = tab.page;
    const size = this.requestedViewport ?? (binding.identity === undefined ? null : this.options.viewport);
    if (size !== null) await page.setViewportSize(size);
    await (this.emulated.get(page) ?? this.applyMedia(page));
    if (binding.identity !== undefined) tab.target ??= await targetIdentity(page);
  }

  private async show(tab: AttemptTab, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const binding = this.current();
    if (binding.page === tab.page) return;
    const page = tab.page;
    await this.prepare(tab, binding);
    signal?.throwIfAborted();
    const now = this.state.kind === 'ready' ? this.state.binding : undefined;
    if (now?.context !== binding.context || !this.tabs.has(tab) || page.isClosed()) return;
    this.publish(now, tab);
    await this.video.pageOpened(page);
  }

  private publish(binding: SessionBinding, tab: AttemptTab): void {
    tab.shownAt = ++this.shown;
    const identity = binding.identity === undefined
      ? undefined
      : { contextId: binding.identity.contextId, ...(tab.target === undefined ? {} : { target: tab.target }) };
    this.state = { kind: 'ready', binding: { ...binding, page: tab.page, ...(identity === undefined ? {} : { identity }) } };
  }

  private inTurn(work: () => Promise<void>, rethrow = false): Promise<void> {
    const run = this.tabWork.then(work);
    this.tabWork = run.catch(() => undefined);
    return rethrow ? run : run.catch(() => undefined);
  }

  private async remapTabs(candidate: SessionBinding): Promise<void> {
    const byTarget = new Map<string, { readonly page: Page; readonly openerId: string | undefined }>();
    for (const page of candidate.context.pages()) {
      const { targetId, openerId } = await targetIdentity(page);
      byTarget.set(targetId, { page, openerId });
    }

    const tabTargets = new Set<string>();
    const tabs = Array.from(this.tabs.open);
    for (const tab of tabs) {
      const page = tab.target === undefined ? undefined : byTarget.get(tab.target.targetId)?.page;
      if (tab.target === undefined || page === undefined) {
        this.tabs.drop(tab);
        continue;
      }
      tabTargets.add(tab.target.targetId);
      this.pageLogs.remap(tab.page, page);
      tab.page = page;
      this.watchTab(tab);
    }

    const isUnowned = (targetId: string): boolean => {
      if (this.pageLogs.isForeignTarget(targetId)) return true;
      const found = byTarget.get(targetId);
      if (tabTargets.has(targetId) || this.pageLogs.isEarlierTarget(targetId) || found === undefined) return false;
      return found.openerId === undefined || isUnowned(found.openerId);
    };
    for (const [targetId, { page }] of byTarget) {
      this.pageLogs.reconnected(page, targetId, this.options.persistent !== undefined && isUnowned(targetId));
    }
  }

  async setViewport(size: { readonly width: number; readonly height: number }): Promise<void> {
    if (typeof size !== 'object' || size === null) throw new TestError('INVALID_ARGUMENT', 'context.setViewport takes { width, height }');
    const { width, height } = size;
    if (![width, height].every((side) => Number.isInteger(side) && side >= 0)) {
      throw new Error(`the viewport needs whole, non-negative pixels, got ${width}x${height}`);
    }
    const page = this.current().page;
    if (page !== null && !page.isClosed()) await page.setViewportSize({ width, height });
    this.requestedViewport = { width, height };
  }

  async emulateMedia(media: WebMedia): Promise<void> {
    this.media = { ...this.media, ...media };
    const { context, page } = this.current();
    if (page !== null && !page.isClosed()) await page.emulateMedia(this.media);
    await this.emulateOnOthers(context, page, (other) => other.emulateMedia(this.media));
  }

  navigatedOffline(): boolean {
    if (!this.offline || this.state.kind !== 'ready') return false;
    const { browser, page } = this.state.binding;
    return browser.isConnected() && page !== null && !page.isClosed();
  }

  async setOffline(offline: boolean): Promise<void> {
    this.offline = offline;
    await setContextOffline(this.current().context, offline);
  }

  private async emulateOnOthers(context: BrowserContext, own: Page | null, emulate: (page: Page) => Promise<void>): Promise<void> {
    const others = context.pages().filter((page) => page !== own && !page.isClosed());
    await Promise.all(others.map(async (page) => {
      try {
        await emulate(page);
      } catch (cause) {
        if (!page.isClosed()) throw cause;
      }
    }));
  }

  private async applyMedia(page: Page): Promise<void> {
    if (Object.keys(this.media).length > 0) await page.emulateMedia(this.media);
  }

  private watchPage(page: Page): void {
    const applied = this.applyMedia(page);
    this.emulated.set(page, applied);
    applied.catch(() => undefined);
    this.orphaned(page);
  }

  async closeTabs(): Promise<void> {
    const binding = this.current();
    this.invalidate();
    const token = this.token();
    this.tabs.dropAll();
    this.state = { kind: 'ready', binding: { ...binding, page: null } };
    await this.video.pageClosing();
    for (const page of binding.context.pages()) await page.close();
    this.check(token);
  }

  async replace(storageState: StorageState | undefined, operation: EngineCall): Promise<void> {
    const previous = this.current();
    if (storageState === undefined) {
      await this.video.pageClosing();
      this.tabs.dropAll();
    }
    await this.transition(previous, operation, async () => {
      if (storageState === undefined) await previous.context.close();
      const context = await previous.browser.newContext(this.options.contextOptions);
      return { browser: previous.browser, context, page: null };
    }, { storageState });
    if (storageState !== undefined) await previous.context.close();
  }

  async close(signal: AbortSignal): Promise<void> {
    const budget = { signal, timeoutMs: CLOSE_FALLBACK_MS };
    const state = this.state;
    this.state = { kind: 'closed' };
    this.lifetime.abort();
    this.generation = {};
    this.tabs.dropAll();
    if (state.kind === 'pending') await withinCleanupBudget(state.work, budget);
    const binding = 'binding' in state ? state.binding : undefined;
    if (binding === undefined) return;
    await withinCleanupBudget(this.video.abandon(budget.signal), budget);
    await withinCleanupBudget(this.release(binding), budget);
  }

  private release(binding: SessionBinding): Promise<void> {
    return this.options.persistent === undefined ? binding.context.close() : binding.browser.close();
  }

  startVideo(signal: AbortSignal): Promise<void> {
    return this.video.arm(this.current().page, signal);
  }

  collectVideo(operation: EngineCall): Promise<readonly VideoSegment[]> {
    return this.finalize(operation, 'video', (signal) => this.video.stop(signal));
  }

  private async finalize<T>(operation: EngineCall, label: string, collect: (signal: AbortSignal) => Promise<T>): Promise<T> {
    try {
      return this.state.kind === 'failed' || this.state.kind === 'closed'
        ? await withConnectionBudget(operation, label, (remaining) => raceAbort(() => collect(remaining().signal), remaining().signal, label))
        : await this.run(operation, label, (current) => collect(current.signal));
    } catch (cause) {
      throw translatePwError(cause, label);
    }
  }
}

async function openTargetIdentity(page: Page): Promise<TargetIdentity | undefined> {
  try {
    return await targetIdentity(page);
  } catch (cause) {
    if (page.isClosed()) {
      return undefined;
    }

    throw cause;
  }
}
