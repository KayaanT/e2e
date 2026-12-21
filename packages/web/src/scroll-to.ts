import type { ElementHandle, JSHandle, Page } from 'playwright-core';
import { Deadline, EngineError, type ScrollEdge } from '@e2e-dev/core/engine';
import { CLOSED_SHADOW_ROOTS_KEY } from './closed-shadow.ts';
import type { ClockHost } from './clock.ts';
import type { ConnectionBudget } from './operation-budget.ts';
import { isPwTimeout, type ActionTarget } from './support.ts';

interface JumpResult {
  readonly state: 'settled' | 'moved' | 'detached';
  readonly from: number;
  readonly extent: number;
}

interface FindArgs {
  readonly edge: ScrollEdge;
  readonly fromCenter: boolean;
  readonly closedRootsKey: string;
  readonly detached: string;
}

const DETACHED = 'e2e: scrollTo start node is not in the document';

const MIN_JUMP_MS = 50;

export function scrollTimeout(edge: ScrollEdge, jumps: number, grew: boolean): EngineError {
  if (jumps === 0) return new EngineError('OPERATION_TIMEOUT', `the budget ran out before the first jump toward the ${edge} edge`, { retryable: false });
  const done = `${jumps} ${jumps === 1 ? 'jump' : 'jumps'}`;
  const reason = grew
    ? `more content kept loading at the ${edge} edge after ${done}, until the budget ran out`
    : `the budget ran out after ${done}, before a jump confirmed the ${edge} edge`;
  return new EngineError('OPERATION_TIMEOUT', reason, { retryable: false });
}

export async function scrollToEdge(page: Page, target: ActionTarget | undefined, edge: ScrollEdge, operation: ConnectionBudget): Promise<void> {
  const deadline = new Deadline(operation.timeoutMs);
  if (target?.kind === 'locator') await target.locator.waitFor({ state: 'visible', timeout: operation.timeoutMs });
  else if (target?.kind === 'element') await target.element.waitForElementState('visible', { timeout: operation.timeoutMs });
  const args: FindArgs = { edge, fromCenter: target === undefined, closedRootsKey: CLOSED_SHADOW_ROOTS_KEY, detached: DETACHED };
  let jumps = 0;
  let firstExtent: number | undefined;
  let grew = false;
  const outOfBudget = (): EngineError => scrollTimeout(edge, jumps, grew);
  const stale = (what: string): EngineError => new EngineError('NODE_STALE', `${what} left the page during scrollTo; re-resolve`, { retryable: true });
  let container: JSHandle<Element | null> | undefined;
  let found = false;
  try {
    for (;;) {
      if (container === undefined) {
        operation.signal.throwIfAborted();
        if (found && deadline.remaining() < MIN_JUMP_MS) throw outOfBudget();
        try {
          container = await findContainer(page, target, args, Math.max(1, deadline.remaining()));
        } catch (cause) {
          if (cause instanceof Error && cause.message.includes(DETACHED)) throw stale('the node');
          if (isPwTimeout(cause)) throw found && target !== undefined ? stale('the scroll container') : outOfBudget();
          throw cause;
        }
        found = true;
      }
      const element = container.asElement();
      if (element === null) return;
      operation.signal.throwIfAborted();
      if (deadline.remaining() < MIN_JUMP_MS) throw outOfBudget();
      const result = await element.evaluate(jumpOnce, edge);
      if (result.state === 'settled') return;
      if (result.state === 'detached') {
        await container.dispose();
        container = undefined;
      } else {
        jumps += 1;
        firstExtent ??= result.from;
        if (result.extent > firstExtent) grew = true;
      }
    }
  } finally {
    await container?.dispose().catch(() => undefined);
  }
}

function findContainer(page: Page, target: ActionTarget | undefined, args: FindArgs, timeout: number): Promise<JSHandle<Element | null>> {
  if (target === undefined) return page.locator(':root').evaluateHandle(scrollContainer, args, { timeout });
  if (target.kind === 'locator') return target.locator.evaluateHandle(scrollContainer, args, { timeout });
  const element: ElementHandle<Element> = target.element;
  return element.evaluateHandle(scrollContainer, args);
}

function scrollContainer(start: Element, args: FindArgs): Element | null {
  if (!start.isConnected) throw new Error(args.detached);
  const vertical = args.edge === 'top' || args.edge === 'bottom';
  const doc = start.ownerDocument;
  const view = doc.defaultView ?? window;
  const scrolling = doc.scrollingElement ?? doc.documentElement;
  const closedRoots = (globalThis as Record<symbol, unknown>)[Symbol.for(args.closedRootsKey)] as WeakMap<Element, ShadowRoot> | undefined;
  const overflowOf = (style: CSSStyleDeclaration): string => (vertical ? style.overflowY : style.overflowX);
  const contained = (style: CSSStyleDeclaration): boolean =>
    style.contain !== 'none' || (style.containerType ?? 'normal').split(' ').some((type) => type !== 'normal' && type !== 'scroll-state');

  const rootStyle = view.getComputedStyle(doc.documentElement);
  const bodyStyle = doc.body === null ? undefined : view.getComputedStyle(doc.body);
  const bodyGivesOverflow = bodyStyle !== undefined && rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible'
    && !contained(rootStyle) && !contained(bodyStyle);
  const viewportScrolls = (): boolean => {
    const overflow = overflowOf(bodyGivesOverflow && bodyStyle !== undefined ? bodyStyle : rootStyle);
    return overflow !== 'hidden' && overflow !== 'clip';
  };
  const scrolls = (element: Element): boolean => {
    const room = vertical ? element.scrollHeight - element.clientHeight : element.scrollWidth - element.clientWidth;
    if (room < 1) return false;
    if (element === scrolling) return viewportScrolls();
    if (element === doc.body && bodyGivesOverflow) return false;
    const overflow = overflowOf(view.getComputedStyle(element));
    return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';
  };
  const slotOf = (element: Element): Element | null => {
    if (element.assignedSlot !== null) return element.assignedSlot;
    const root = element.parentElement === null ? undefined : closedRoots?.get(element.parentElement);
    return root === undefined ? null : [...root.querySelectorAll('slot')].find((slot) => slot.assignedNodes().includes(element)) ?? null;
  };
  const parentOf = (element: Element): Element | null => {
    const slot = slotOf(element);
    if (slot !== null) return slot;
    if (element.parentElement !== null) return element.parentElement;
    const parent = element.parentNode;
    return parent !== null && parent.nodeType === 11 && 'host' in parent ? (parent as ShadowRoot).host : null;
  };

  let from: Element | null = start;
  if (args.fromCenter && scrolls(scrolling)) return scrolling;
  if (args.fromCenter) {
    const x = view.innerWidth / 2;
    const y = view.innerHeight / 2;
    from = doc.elementFromPoint(x, y);
    while (from !== null) {
      const root: ShadowRoot | null | undefined = from.shadowRoot ?? closedRoots?.get(from);
      const inner = root?.elementFromPoint(x, y) ?? null;
      if (inner === null || inner === from) break;
      from = inner;
    }
  }
  for (let element = from; element !== null; element = parentOf(element)) {
    if (scrolls(element)) return element;
    if (element === scrolling) break;
  }
  return scrolls(scrolling) ? scrolling : null;
}

function jumpOnce(container: Element, edge: ScrollEdge): Promise<JumpResult> {
  if (!container.isConnected) return Promise.resolve({ state: 'detached', from: 0, extent: 0 });
  const vertical = edge === 'top' || edge === 'bottom';
  const view = container.ownerDocument.defaultView ?? window;
  const extentOf = (): number => (vertical ? container.scrollHeight : container.scrollWidth);
  const offsetOf = (): number => (vertical ? container.scrollTop : container.scrollLeft);
  const start = offsetOf();
  const far = extentOf();
  const offset = edge === 'top' || edge === 'left' ? -far : far;
  container.scrollTo(vertical ? { top: offset, behavior: 'instant' } : { left: offset, behavior: 'instant' });
  const extent = extentOf();
  const landed = offsetOf();
  const read = (): JumpResult => ({
    state: landed === start && extentOf() === extent && offsetOf() === landed ? 'settled' : 'moved',
    from: far,
    extent: extentOf(),
  });
  if (container.ownerDocument.visibilityState === 'hidden') return Promise.resolve(read());
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve(read());
    };
    // oxlint-disable-next-line no-underscore-dangle -- Playwright's name for its page clock, which keeps the native timers
    const timers = (view as ClockHost).__pwClock?.builtins ?? view;
    timers.requestAnimationFrame(() => timers.setTimeout(finish, 0));
    timers.setTimeout(finish, 100);
  });
}
