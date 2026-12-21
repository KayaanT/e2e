import type { ElementHandle, JSHandle, Page } from 'playwright-core';
import { Deadline, EngineError, pollCondition, TestError, type KeyModifier, type LocatorAction, type NodeRef, type PointerAction, type SelectOption, type ViewportPoint } from '@e2e-dev/core/engine';
import {
  asActionable,
  describe,
  dispatchedInput,
  invalidState,
  isClassified,
  isNavigationRace,
  isPwTimeout,
  isSelectorParseError,
  message,
  nearestPixel,
  performElementSwipe,
  performPointDrag,
  performPointerDrag,
  performPointSwipe,
  POST_DISPATCH_PATTERN,
  statPath,
  translatePwError,
  targetPage,
  type ActionTarget,
} from './support.ts';
import type { ConnectionBudget } from './operation-budget.ts';
import { scrollToEdge } from './scroll-to.ts';

const DEFAULT_LONG_PRESS_MS = 500;

function heldKeys(action: Extract<LocatorAction, { kind: 'tap' | 'doubleTap' | 'secondaryTap' | 'multiTap' }>): { modifiers?: KeyModifier[] } {
  return action.modifiers === undefined ? {} : { modifiers: [...action.modifiers] };
}

const DETACHED_PATTERN = /element (is |was )?(detached|not attached)/i;

const TARGET_CLOSED_PATTERN = /Target page, context or browser has been closed|(?:Target|Page) closed/i;

const CLOSE_EVENT_WAIT_MS = 1000;

export async function closedUnder(page: Page, cause: unknown, timeoutMs: number, signal: AbortSignal, frameGone = false): Promise<boolean> {
  if (!page.isClosed() && !signal.aborted) {
    let waitForClose = TARGET_CLOSED_PATTERN.test(message(cause));
    if (!waitForClose && frameGone) {
      try {
        await page.evaluate(() => 0);
        return false;
      } catch (probeCause) {
        waitForClose = TARGET_CLOSED_PATTERN.test(message(probeCause));
      }
    }
    if (!page.isClosed() && !signal.aborted && waitForClose) {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          page.off('close', done);
          signal.removeEventListener('abort', done);
          resolve();
        };
        const timer = setTimeout(done, Math.min(Math.max(1, timeoutMs), CLOSE_EVENT_WAIT_MS));
        page.once('close', done);
        signal.addEventListener('abort', done, { once: true });
      });
    }
  }

  if (!page.isClosed()) return false;

  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  return page.context().browser()?.isConnected() !== false;
}

const ARIA_ROLES = [
  'alert', 'alertdialog', 'application', 'article', 'banner', 'blockquote', 'button', 'caption', 'cell', 'checkbox',
  'code', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'definition', 'deletion', 'dialog', 'directory',
  'document', 'emphasis', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell', 'group', 'heading', 'img',
  'insertion', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'mark', 'marquee', 'math', 'menu', 'menubar',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'meter', 'navigation', 'none', 'note', 'option', 'paragraph',
  'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row', 'rowgroup', 'rowheader', 'scrollbar',
  'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status', 'strong', 'subscript', 'superscript', 'switch',
  'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox', 'time', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid',
  'treeitem',
];

async function setChecked(target: ActionTarget, checked: boolean, operation: ConnectionBudget): Promise<void> {
  const deadline = new Deadline(operation.timeoutMs);
  const remaining = (): number => Math.max(1, deadline.remaining());
  const element: ElementHandle<Element> =
    target.kind === 'element' ? target.element : await target.locator.elementHandle({ timeout: operation.timeoutMs });
  const verb = checked ? 'check' : 'uncheck';
  let control: JSHandle<Element> | undefined;
  let watch: JSHandle<ChangeWatch | null> | undefined;
  let settled = false;
  try {
    const resolved = await element.evaluateHandle(checkControl, ARIA_ROLES);
    control = resolved;
    const read = async (): Promise<{ readonly checked: boolean; readonly radio: RadioKind; readonly native: boolean }> => {
      const state = await resolved.evaluate(checkedState, ARIA_ROLES);
      if (state === 'detached') throw new EngineError('NODE_STALE', `${verb}: element is not attached to the DOM`, { retryable: true });
      if (state === 'uncheckable') throw new EngineError('NOT_ACTIONABLE', `${verb}: Not a checkbox or radio button`, { retryable: false });
      return state;
    };

    const initial = await read();
    if (initial.checked === checked) return;

    if (!checked && initial.radio === 'native') {
      throw new EngineError('NOT_ACTIONABLE', 'uncheck cannot clear a radio button; select another radio in its group', {
        retryable: false,
      });
    }

    const frame = await element.ownerFrame();
    if (frame === null) throw invalidState('element is detached from every frame');
    const page = frame.page();
    const inChildFrame = frame !== page.mainFrame();
    let report: Promise<boolean | null>;
    if (initial.native) {
      watch = await resolved.evaluateHandle(watchChange, remaining());
      report = watch
        .evaluate((entry) => (entry === null ? null : entry.promise))
        .then(
          (value) => {
            settled = true;
            return value;
          },
          () => {
            settled = true;
            return null;
          },
        );
    } else {
      settled = true;
      report = Promise.resolve(null);
    }
    const hint = !checked && initial.radio === 'aria' ? '; a radio usually clears only when another radio in its group is selected' : '';
    const unchanged = (detail = ''): EngineError =>
      new EngineError('NOT_ACTIONABLE', `${verb} clicked the control but its checked state did not change${detail}${hint}`, {
        retryable: false,
      });
    const pageClosed = (cause: unknown, frameGone = false): Promise<boolean> =>
      closedUnder(page, cause, remaining(), operation.signal, frameGone);
    const closedOutcome = async (cause: unknown): Promise<void> => {
      const reported = await report;
      if (reported === checked) return;
      if (reported === !checked) throw unchanged(' before its page closed');
      throw new EngineError('NOT_ACTIONABLE', `${verb} clicked the control, but its page closed before its checked state could be read${hint}`, {
        retryable: false,
        cause,
      });
    };
    try {
      await clickControl({ kind: 'element', element }, verb, { timeout: remaining(), signal: operation.signal, trial: true });
      if ((await read()).checked === checked) return;
      await clickControl({ kind: 'element', element }, verb, { timeout: remaining(), signal: operation.signal });
    } catch (cause) {
      if (!dispatchedInput(cause) || !(await pageClosed(cause))) throw cause;

      await closedOutcome(cause);
      return;
    }

    let firstRead = true;
    await pollCondition({
      deadline,
      signal: operation.signal,
      negated: false,
      evaluate: async () => {
        const first = firstRead;
        firstRead = false;
        try {
          return (await read()).checked === checked;
        } catch (cause) {
          if (await pageClosed(cause, first && inChildFrame && isNavigationRace(cause))) {
            if (!first) throw unchanged(' before its page closed');

            await closedOutcome(cause);
            return true;
          }
          if (!DETACHED_PATTERN.test(message(cause)) && !isNavigationRace(cause)) throw cause;
          if (first) return true;
          throw unchanged(' before the control was replaced');
        }
      },
      onTimeout: () => unchanged(),
    });
  } finally {
    if (watch !== undefined) {
      const handle = watch;
      if (settled) {
        void handle.dispose().catch(() => undefined);
      } else {
        void handle
          .evaluate((entry) => entry?.stop())
          .catch(() => undefined)
          .finally(() => void handle.dispose().catch(() => undefined));
      }
    }
    void control?.dispose().catch(() => undefined);
    if (target.kind === 'locator') void element.dispose().catch(() => undefined);
  }
}

type RadioKind = 'native' | 'aria' | null;

type CheckedState = { readonly checked: boolean; readonly radio: RadioKind; readonly native: boolean } | 'detached' | 'uncheckable';

interface ChangeWatch {
  readonly promise: Promise<boolean | null>;
  readonly stop: () => void;
}

function checkControl(node: Element, roles: readonly string[]): Element {
  const matches = (element: Element, selector: string): boolean => Element.prototype.matches.call(element, selector);
  const attr = (element: Element, name: string): string | null => Element.prototype.getAttribute.call(element, name);
  const closest = (element: Element, selector: string): Element | null => Element.prototype.closest.call(element, selector);
  const role = (element: Element): string =>
    (attr(element, 'role') ?? '').trim().split(/\s+/).map((token) => token.toLowerCase()).find((token) => roles.includes(token)) ?? '';
  const editable = (element: Element): boolean => element instanceof HTMLElement && element.isContentEditable;
  const parentGetter = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement')?.get;
  const parentOf = (element: Element): Element | null => (parentGetter === undefined ? element.parentElement : (parentGetter.call(element) as Element | null));
  let control = node;
  if (!matches(control, 'input, textarea, select') && !editable(control)) {
    for (let at: Element | null = control; at !== null; at = parentOf(at)) {
      if (matches(at, 'button') || ['button', 'checkbox', 'switch', 'radio'].includes(role(at))) {
        control = at;
        break;
      }
    }
  }

  if (matches(control, 'a, input, textarea, button, select, option, optgroup') || editable(control)) return control;
  if (['link', 'button', 'checkbox', 'switch', 'radio'].includes(role(control))) return control;
  const label = closest(control, 'label');
  return label instanceof HTMLLabelElement ? (label.control ?? control) : control;
}

function checkedState(control: Element, roles: readonly string[]): CheckedState {
  if (!control.isConnected) return 'detached';
  if (control instanceof HTMLInputElement && (control.type === 'checkbox' || control.type === 'radio')) {
    return { checked: control.checked, radio: control.type === 'radio' ? 'native' : null, native: true };
  }

  const attr = (element: Element, name: string): string | null => Element.prototype.getAttribute.call(element, name);
  const role = (attr(control, 'role') ?? '').trim().split(/\s+/).map((token) => token.toLowerCase()).find((token) => roles.includes(token)) ?? '';
  if (!['checkbox', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'switch', 'treeitem'].includes(role)) return 'uncheckable';
  return { checked: (attr(control, 'aria-checked') ?? '').toLowerCase() === 'true', radio: role === 'radio' ? 'aria' : null, native: false };
}

function watchChange(control: Element, ms: number): ChangeWatch | null {
  if (!(control instanceof HTMLInputElement)) return null;
  const input = control;
  const root = input.getRootNode();
  const scope = root instanceof ShadowRoot ? root : window;
  // oxlint-disable-next-line no-underscore-dangle -- Playwright's name for its page clock, which keeps the native timers
  const timers = (window as { __pwClock?: { builtins?: Pick<Window, 'setTimeout' | 'clearTimeout'> } }).__pwClock?.builtins ?? window;
  let resolve: (state: boolean | null) => void = () => undefined;
  const promise = new Promise<boolean | null>((r) => {
    resolve = r;
  });
  const done = (state: boolean | null): void => {
    scope.removeEventListener('change', changed);
    timers.clearTimeout(timer);
    resolve(state);
  };
  const changed = (event: Event): void => {
    if (event.isTrusted && event.target === input) done(input.checked);
  };
  scope.addEventListener('change', changed);
  const timer = timers.setTimeout(() => done(null), ms);
  return { promise, stop: () => done(null) };
}

const UNRENDERED = 'the control and its labels are not visible';

function pickStandIn(node: Element, unrendered: string): HTMLLabelElement | null {
  if (!(node instanceof HTMLInputElement) || (node.type !== 'checkbox' && node.type !== 'radio') || node.matches(':disabled')) {
    return null;
  }
  const labels = [...(node.labels ?? [])];
  const root = node.getRootNode();
  if (labels.length === 0 || (!(root instanceof Document) && !(root instanceof ShadowRoot))) return null;
  const INTERACTIVE = 'a,button,input,select,textarea,summary,[contenteditable],[role="button"],[role="link"]';
  const hasBox = ({ width, height }: DOMRect): boolean => width > 0 && height > 0;
  const centre = ({ left, top, width, height }: DOMRect): [number, number] => [left + width / 2, top + height / 2];
  const topmost = (x: number, y: number): Element | undefined =>
    root.elementsFromPoint(x, y).find((hit) => hit === node || labels.some((label) => label.contains(hit)));
  const pressesInteractive = (label: HTMLLabelElement, hit: Element | undefined): boolean =>
    label.contains(hit?.closest(INTERACTIVE) ?? null);
  node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const box = node.getBoundingClientRect();
  if (!hasBox(box)) {
    const shown = labels.filter((label) => hasBox(label.getBoundingClientRect()) && label.checkVisibility({ visibilityProperty: true }));
    if (shown.length === 0) throw new Error(unrendered);
    return (
      shown.find((label) => {
        label.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        return !pressesInteractive(label, topmost(...centre(label.getBoundingClientRect())));
      }) ?? null
    );
  }
  const [x, y] = centre(box);
  const hit = topmost(x, y);
  if (hit === undefined) throw new Error(unrendered);
  const label = labels.find((own) => own.contains(hit));
  if (label === undefined || pressesInteractive(label, hit)) return null;
  const outer = label.getBoundingClientRect();
  return x >= outer.left && x <= outer.right && y >= outer.top && y <= outer.bottom ? label : null;
}

function controlPoint(label: HTMLLabelElement): { x: number; y: number } | null {
  const box = label.control?.getBoundingClientRect();
  if (box === undefined || box.width === 0 || box.height === 0) return null;
  const outer = label.getBoundingClientRect();
  return { x: box.left + box.width / 2 - outer.left, y: box.top + box.height / 2 - outer.top };
}

async function clickControl(
  target: ActionTarget,
  verb: 'tap' | 'check' | 'uncheck',
  options: { timeout: number; signal: AbortSignal; modifiers?: KeyModifier[]; trial?: boolean },
): Promise<void> {
  const { signal, ...click } = options;
  const deadline = new Deadline(options.timeout);
  const remaining = (): number => Math.max(1, deadline.remaining());
  let label: ElementHandle<HTMLLabelElement> | undefined;
  let firstRead = true;
  await pollCondition({
    deadline,
    signal,
    negated: false,
    evaluate: async () => {
      const first = firstRead;
      firstRead = false;
      try {
        const handle =
          target.kind === 'locator'
            ? await target.locator.evaluateHandle(pickStandIn, UNRENDERED, { timeout: remaining() })
            : await target.element.evaluateHandle(pickStandIn, UNRENDERED);
        label = handle.asElement() ?? undefined;
        if (label === undefined) void handle.dispose().catch(() => undefined);
        return true;
      } catch (cause) {
        if (message(cause).includes(UNRENDERED)) return undefined;
        if (!first && isPwTimeout(cause)) return undefined;
        throw cause;
      }
    },
    onTimeout: () =>
      new EngineError('NOT_ACTIONABLE', `${verb} did not become actionable in time: ${UNRENDERED}`, { retryable: false }),
  });
  if (label === undefined) {
    signal.throwIfAborted();
    await asActionable(target).click({ ...click, signal, timeout: remaining() });
    return;
  }
  try {
    const position = await label.evaluate(controlPoint);
    signal.throwIfAborted();
    await label.click({ ...click, signal, timeout: remaining(), ...(position === null ? {} : { position }) });
  } finally {
    void label.dispose().catch(() => undefined);
  }
}

async function uploadFiles(target: ActionTarget, files: Parameters<ElementHandle['setInputFiles']>[0], operation: ConnectionBudget): Promise<void> {
  const deadline = new Deadline(operation.timeoutMs);
  const remaining = (): number => Math.max(1, deadline.remaining());
  const element =
    target.kind === 'element' ? target.element : await target.locator.elementHandle({ timeout: operation.timeoutMs });
  try {
    if (await isFileInput(element)) {
      operation.signal.throwIfAborted();
      await element.setInputFiles(files, { timeout: remaining() });
      return;
    }
    const page = await targetPage(target);
    operation.signal.throwIfAborted();
    const opened = page.waitForEvent('filechooser', { timeout: remaining() });
    opened.catch(() => undefined);
    await element.click({ timeout: remaining() });
    const chooser = await opened.catch((cause: unknown) => {
      if (!isPwTimeout(cause)) throw cause;
      throw new EngineError('NOT_ACTIONABLE', 'upload clicked the control but it opened no file chooser', {
        retryable: false,
        cause,
      });
    });
    operation.signal.throwIfAborted();
    await chooser.setFiles(files, { timeout: remaining() });
  } finally {
    if (target.kind === 'locator') void element.dispose().catch(() => undefined);
  }
}

function isFileInput(element: ElementHandle<Element>): Promise<boolean> {
  return element.evaluate((node) => {
    const control = node instanceof HTMLInputElement ? node : node.closest('label')?.control;
    return control instanceof HTMLInputElement && control.type === 'file';
  });
}

export async function dispatchLocatorAction(
  target: ActionTarget,
  action: LocatorAction,
  operation: ConnectionBudget,
  lookup: (ref: NodeRef) => Promise<ActionTarget>,
): Promise<void> {
  const timeout = operation.timeoutMs;
  const locator = asActionable(target);
  switch (action.kind) {
    case 'tap':
      await clickControl(target, 'tap', { timeout, signal: operation.signal, ...heldKeys(action) });
      return;
    case 'doubleTap':
      await locator.dblclick({ timeout, ...heldKeys(action) });
      return;
    case 'multiTap':
      await locator.click({ clickCount: action.count, timeout, ...heldKeys(action) });
      return;
    case 'secondaryTap':
      await locator.click({ button: 'right', timeout, ...heldKeys(action) });
      return;
    case 'longPress':
      await locator.click({ timeout, delay: action.durationMs ?? DEFAULT_LONG_PRESS_MS });
      return;
    case 'fill':
      await locator.fill(action.value, { timeout });
      return;
    case 'clear':
      await locator.fill('', { timeout });
      return;
    case 'press':
      await locator.press(action.key, { timeout });
      return;
    case 'check':
    case 'uncheck':
      await setChecked(target, action.kind === 'check', operation);
      return;
    case 'focus':
      if (target.kind === 'locator') await target.locator.focus({ timeout });
      else await target.element.focus();
      return;
    case 'blur':
      if (target.kind === 'locator') {await target.locator.blur({ timeout });}
      else {
        const attached = await target.element.evaluate((node) => {
          const view = node.ownerDocument.defaultView;
          if (!node.isConnected || view === null) return false;
          if (node instanceof view.HTMLElement) {view.HTMLElement.prototype.blur.call(node);}
          else if (node instanceof view.SVGElement) {view.SVGElement.prototype.blur.call(node);}
          else if (typeof view.MathMLElement === 'function' && node instanceof view.MathMLElement) {
            view.MathMLElement.prototype.blur.call(node);
          }
          return true;
        });
        if (!attached) throw new EngineError('NODE_STALE', 'element is detached', { retryable: true });
      }
      return;
    case 'hover':
      await locator.hover({ timeout });
      return;
    case 'scrollIntoView':
      await locator.scrollIntoViewIfNeeded({ timeout });
      return;
    case 'selectOption': {
      const value = action.value;
      if (typeof value === 'string') {
        await locator.selectOption({ label: value }, { timeout });
      } else if (value.index !== undefined) {
        await locator.selectOption({ index: value.index }, { timeout });
      } else if (value.value !== undefined) {
        await locator.selectOption({ value: value.value }, { timeout });
      } else {
        await locator.selectOption({ label: value.label }, { timeout });
      }
      return;
    }
    case 'setInputFiles':
      for (const file of action.paths) {
        const stats = statPath(file);
        if (stats instanceof Error) throw new TestError('INVALID_ARGUMENT', `setInputFiles path does not exist or is under a directory the runner cannot search: ${stats.message}`);
      }
      await uploadFiles(target, [...action.paths], operation);
      return;
    case 'setInputFilePayloads': {
      const files = action.files.map((file) => ({
        ...file, buffer: Buffer.from(file.buffer.buffer, file.buffer.byteOffset, file.buffer.byteLength),
      }));
      await uploadFiles(target, files, operation);
      return;
    }
    case 'dragTo': {
      const other = await lookup(action.target);
      operation.signal.throwIfAborted();
      if (target.kind === 'locator' && other.kind === 'locator') {
        await target.locator.dragTo(other.locator, { timeout });
      } else {
        await performPointerDrag(target, other, timeout);
      }
      return;
    }
    case 'swipe':
      await performElementSwipe(target, action.direction, action.distance, timeout);
      return;
    case 'scrollTo':
      await scrollToEdge(await targetPage(target), target, action.edge, operation);
      return;
  }
}

export async function dispatchPointerAction(
  page: Page,
  at: ViewportPoint,
  action: PointerAction,
  signal?: AbortSignal,
  onInputSent?: () => void,
): Promise<void> {
  const { mouse } = page;
  const point = nearestPixel(at);
  if (action.kind !== 'swipe') onInputSent?.();

  switch (action.kind) {
    case 'tap':
      await mouse.click(point.x, point.y);
      return;
    case 'doubleTap':
      await mouse.dblclick(point.x, point.y);
      return;
    case 'secondaryTap':
      await mouse.click(point.x, point.y, { button: 'right' });
      return;
    case 'longPress':
      await mouse.click(point.x, point.y, { delay: action.durationMs ?? DEFAULT_LONG_PRESS_MS });
      return;
    case 'hover':
      await mouse.move(point.x, point.y);
      return;
    case 'dragTo':
      await performPointDrag(mouse, point, action.target, undefined, signal);
      return;
    case 'swipeTo':
      await performPointDrag(mouse, point, action.target, action.durationMs, signal);
      return;
    case 'swipe':
      await performPointSwipe(page, point, action.direction, action.distance, signal, onInputSent);
      return;
  }
}

function inputCutOff(cause: unknown, label: string): EngineError | undefined {
  if (!(cause instanceof EngineError) || cause.code !== 'OPERATION_TIMEOUT') return undefined;
  return new EngineError('ACTION_MAY_HAVE_COMMITTED', `${label} timed out before the page answered; its input may have been dispatched`, {
    retryable: false,
    cause,
  });
}

export function classifyInputError(cause: unknown, label: string): Error {
  return inputCutOff(cause, label) ?? translatePwError(cause, label);
}

function isSensitive(action: LocatorAction): action is LocatorAction & { kind: 'fill'; sensitive: true } {
  return action.kind === 'fill' && action.sensitive;
}

function redactSensitive(text: string, action: LocatorAction): string {
  if (!isSensitive(action) || action.value.length === 0) return text;
  return text.replaceAll(action.value, '[redacted]');
}

const BLOCKER_PATTERN =
  /^element is (?:not (?:visible|enabled|stable|editable)|outside of the viewport|inert)$|^option being selected is not enabled$| intercepts pointer events$/i;

const FRACTIONAL_TIMEOUT_PATTERN = /^([\w.]+: Timeout )(\d+\.\d+)(ms exceeded)/;

function roundTimeoutHeadline(text: string): string {
  return text.replace(
    FRACTIONAL_TIMEOUT_PATTERN,
    (_match, head: string, ms: string, tail: string) => `${head}${Math.ceil(Number(ms))}${tail}`,
  );
}

function actionabilitySummary(text: string, action: LocatorAction): string {
  const [headline = text, ...log] = text.split('\n');
  const prefix = `${action.kind} did not become actionable in time: `;
  for (const line of log.toReversed()) {
    const entry = line.trim();
    if (action.kind === 'selectOption' && entry === '- did not find some options') {
      return `selectOption found no option ${wantedOption(action.value)}: ${text}`;
    }
    const blocker = entry.replace(/^- /, '');
    if (BLOCKER_PATTERN.test(blocker)) return `${prefix}${headline} ${blocker}`;
  }
  return prefix + text;
}

function wantedOption(value: SelectOption): string {
  if (typeof value === 'string') return `labeled ${describe(value)}`;
  if (value.index !== undefined) return `at index ${describe(value.index)}`;
  if (value.value !== undefined) return `with value ${describe(value.value)}`;
  return `labeled ${describe(value.label)}`;
}

export function classifyActionError(rawCause: unknown, action: LocatorAction): Error {
  if (action.kind === 'scrollTo' && rawCause instanceof EngineError) return rawCause;
  const cut = inputCutOff(rawCause, action.kind);
  if (cut !== undefined) return cut;
  if (isClassified(rawCause)) return rawCause;
  const text = redactSensitive(message(rawCause), action);
  const cause = isSensitive(action) ? undefined : rawCause;
  if (isSelectorParseError(rawCause)) {
    return new TestError('INVALID_LOCATOR', `${action.kind} failed: ${text}`, cause === undefined ? {} : { cause });
  }
  if (/strict mode violation/i.test(text)) {
    if (POST_DISPATCH_PATTERN.test(text)) {
      return new EngineError(
        'ACTION_MAY_HAVE_COMMITTED',
        `${action.kind} matched more than one element after its input was dispatched: ${text}`,
        { retryable: false, cause },
      );
    }
    return new EngineError('NODE_STALE', text, { retryable: true, cause });
  }
  if (DETACHED_PATTERN.test(text)) {
    return new EngineError('NODE_STALE', text, { retryable: true, cause });
  }
  if (/Timeout .*exceeded/i.test(text) || isPwTimeout(rawCause)) {
    if (POST_DISPATCH_PATTERN.test(text)) {
      return new EngineError(
        'ACTION_MAY_HAVE_COMMITTED',
        `${action.kind} timed out after its input was dispatched: ${text}`,
        { retryable: false, cause },
      );
    }
    const shown = isPwTimeout(rawCause) ? roundTimeoutHeadline(text) : text;
    return new EngineError('NOT_ACTIONABLE', actionabilitySummary(shown, action), { retryable: false, cause });
  }
  if ((action.kind === 'setInputFiles' || action.kind === 'setInputFilePayloads') && text.includes('Non-multiple file input can only accept single file')) {
    return new TestError('INVALID_ARGUMENT', text, { cause });
  }
  if (/not an? <?(input|checkbox|radio|select)|not editable|not checkable/i.test(text)
    || ((action.kind === 'fill' || action.kind === 'clear') && /Input of type "[^"]+" cannot be filled|Cannot type text into input\[type=number\]/.test(message(rawCause)))) {
    return new EngineError('NOT_ACTIONABLE', text, { retryable: false, cause });
  }
  return new EngineError('ENGINE_FAILURE', text, { retryable: false, cause });
}
