import { withTimeout } from '@e2e-dev/core/engine';
import type { Frame, JSHandle, Page } from 'playwright-core';

const FRAME_BUDGET_MS = 1_000;

function hideCaret(): () => void {
  const closed = (globalThis as Record<symbol, WeakMap<Element, ShadowRoot> | undefined>)[Symbol.for('e2e.closedShadowRoots')];
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(':focus, :focus [contenteditable] { caret-color: transparent !important; }');
  const roots = new Set<Document | ShadowRoot>();
  const watched = new Set<EventTarget>();
  const watch = (target: EventTarget): void => {
    if (watched.has(target)) return;
    watched.add(target);
    target.addEventListener('focusin', follow, true);
  };
  const follow = (): void => {
    let root: Document | ShadowRoot = document;
    let active = root.activeElement;
    while (active !== null) {
      const shadow = active.shadowRoot ?? closed?.get(active);
      if (shadow) watch(shadow);
      if (!shadow?.activeElement) break;
      root = shadow;
      active = shadow.activeElement;
    }
    const editable = active !== null
      && (active.localName === 'input' || active.localName === 'textarea' || (active as Partial<HTMLElement>).isContentEditable === true);
    if (!editable || roots.has(root)) return;
    roots.add(root);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  };
  watch(globalThis);
  follow();
  return () => {
    for (const target of watched) target.removeEventListener('focusin', follow, true);
    for (const root of roots) root.adoptedStyleSheets = root.adoptedStyleSheets.filter((other) => other !== sheet);
  };
}

async function inFrame<T>(work: Promise<T>): Promise<T | undefined> {
  try {
    return await withTimeout(work, FRAME_BUDGET_MS, () => new Error('screenshot caret stylesheet timed out'));
  } catch {
    return undefined;
  }
}

async function adoptInFrame(frame: Frame): Promise<JSHandle<() => void> | undefined> {
  const work = frame.evaluateHandle(hideCaret);
  const undo = await inFrame(work);
  if (undo !== undefined) return undo;
  void work
    .then((late) => late.evaluate((show) => show()).then(() => late.dispose()))
    .catch(() => undefined);
  return undefined;
}

export async function withHiddenCaret<T>(page: Page, capture: () => Promise<T>): Promise<T> {
  const undos = await Promise.all(page.frames().map(adoptInFrame));
  try {
    return await capture();
  } finally {
    await Promise.all(
      undos.map(async (undo) => {
        if (undo === undefined) return;
        await inFrame((async () => {
          try {
            await undo.evaluate((show) => show());
          } finally {
            await undo.dispose();
          }
        })());
      }),
    );
  }
}
