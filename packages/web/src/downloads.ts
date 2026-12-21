import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Browser, BrowserContext, CDPSession, Download, Page } from 'playwright-core';
import { EngineError, TestError } from '@e2e-dev/core/engine';
import type { LeaseDownloads } from './provider.ts';
import { invalidState, message } from './support.ts';
import { NO_PAGE_OPEN } from './tab-target.ts';

export function downloadTimeout(api: string, waitMs: number, triggerMs: number | undefined, started: number, count: number): TestError {
  if (triggerMs === undefined) return new TestError('ACTION_FAILED', `${api} exceeded its timeout of ${waitMs}ms`);
  if (started < count) {
    const progress = count === 1 ? 'no download' : `${started} of ${count} downloads`;
    return new TestError('ACTION_FAILED', `${progress} started within ${waitMs}ms; the trigger resolved after ${triggerMs}ms`);
  }
  const subject = count === 1 ? 'the download' : `${count} downloads`;
  return new TestError('ACTION_FAILED', `${subject} did not finish within ${waitMs}ms`);
}

const browserSessions = new WeakMap<Browser, Promise<CDPSession>>();

export async function saveDownloadsTo(context: BrowserContext, dir: string, signal?: AbortSignal): Promise<void> {
  const browser = context.browser();
  if (browser === null) throw invalidState('the context has no browser to set a download directory on');
  const page = context.pages().find((each) => !each.isClosed());
  if (page === undefined) throw invalidState(NO_PAGE_OPEN);
  const pageSession = await context.newCDPSession(page);
  let browserContextId: string | undefined;
  try {
    ({ targetInfo: { browserContextId } } = await pageSession.send('Target.getTargetInfo'));
  } finally {
    await pageSession.detach().catch(() => undefined);
  }
  let session = browserSessions.get(browser);
  if (session === undefined) {
    session = browser.newBrowserCDPSession();
    browserSessions.set(browser, session);
    session.catch(() => browserSessions.delete(browser));
  }
  const browserSession = await session;
  signal?.throwIfAborted();
  await browserSession.send('Browser.setDownloadBehavior', {
    behavior: 'allowAndName',
    downloadPath: dir,
    eventsEnabled: true,
    ...(browserContextId === undefined ? {} : { browserContextId }),
  });
}

export function onDownloads(context: BrowserContext, listener: (download: Download) => void): () => void {
  const watched = new Set<Page>();
  const watch = (page: Page): void => {
    watched.add(page);
    page.on('download', listener);
  };
  for (const page of context.pages()) watch(page);
  context.on('page', watch);
  return () => {
    context.off('page', watch);
    for (const page of watched) page.off('download', listener);
  };
}

export async function saveFromBrowser(download: Download, downloads: LeaseDownloads, file: string, signal: AbortSignal): Promise<void> {
  const failure = await download.failure();
  if (failure !== null) throw new EngineError('ENGINE_FAILURE', `download failed: ${failure}`, { retryable: false });
  const saved = path.posix.join(downloads.dir, path.basename(await download.path()));
  await writeFile(file, await downloads.read(saved, signal, download.suggestedFilename()));
}

export async function saveLocally(download: Download, file: string, unserved: string | undefined): Promise<void> {
  try {
    await download.saveAs(file);
  } catch (cause) {
    if (unserved === undefined) throw cause;
    throw new EngineError('ENGINE_FAILURE', `download failed: ${message(cause)}; ${unserved}`, { retryable: false, cause });
  }
}
