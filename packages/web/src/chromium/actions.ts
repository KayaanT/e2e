import { statSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { CLOSED_SHADOW_ROOTS_KEY } from '../closed-shadow.ts';
import { scrollTimeout } from '../scroll-to.ts';
import { scrollDelta, scrollExtent } from '../support.ts';
import { mimeTypeForPath } from './mime.ts';
import {
  CallBudget,
  EngineError,
  LOCATOR_ACTION_KINDS,
  POINTER_ACTION_KINDS,
  pollCondition,
  sleep,
  TestError,
  type CallFailureTranslation,
  type Deadline,
  type EngineActions,
  type EngineCall,
  type EnginePointerActions,
  type EnginePressOptions,
  type EngineTypeOptions,
  type KeyModifier,
  type LocatorAction,
  type NodeRef,
  type PointerAction,
  type ScrollDirection,
  type SwipeAction,
  type ViewportPoint,
  withTimeout,
} from '@e2e-dev/core/engine';
import { actionableTarget, beforeDeadline, confirmUnderPointer, ENDED, op, requireEditableFocus, RETRY_ALIGNS, toPage, waitFrames, waitReady, whole, type ActionableTarget, type Box, type NodeTarget } from './actionability.ts';
import type { Session } from './cdp/connection.ts';
import type { MouseButton } from './cdp/input.ts';
import { classifyCdpActionError, classifyCdpInputError, isDisconnectedError, isPreMutationDetached, isStaleProtocolError, lostFocus, notActionable, stale } from './errors.ts';
import { nextFrame, reportChecked, type NodeOps } from './in-page/node-ops.ts';
import { locate } from './locate.ts';
import { newObjectGroup, WORLD_NAME, type CdpPage } from './page.ts';
import { ROOT_NODE_ID, type CdpRefRegistry, type RefHome } from './read.ts';

export const WEB_ACTIONS: EngineActions = { kinds: [...LOCATOR_ACTION_KINDS, 'blur', 'setInputFilePayloads', 'multiTap', 'scrollTo'], modifiers: true };

export const WEB_POINTER_ACTIONS: EnginePointerActions = { kinds: POINTER_ACTION_KINDS };

const DEFAULT_LONG_PRESS_MS = 500;
const RELEASE_MARGIN_MS = 100;
const FRAME_MS = 16;
const MIN_JUMP_MS = 50;
const MAX_REMOTE_UPLOAD_BYTES = 50 * 1024 * 1024;
const SWIPE_TO_MS = 300;
const TOUCH_SLOP_PX = 15;
const DRAG_HOLD_MS = 50;
const TOUCH_STEPS = 8;
const MIN_TOUCH_SWIPE_PX = 16;
const TOUCH_REST_MS = 60;
const MAX_DRAG_SHARE = 0.65;

type ActionOf<K extends LocatorAction['kind']> = Extract<LocatorAction, { readonly kind: K }>;

type SwipePath = { readonly from: ViewportPoint; readonly to: ViewportPoint };

type Touch = (at: ViewportPoint, held?: (move: (to: ViewportPoint) => Promise<void>) => Promise<void>) => Promise<void>;

interface Step extends NodeTarget {
  readonly registry: CdpRefRegistry;
  readonly home: RefHome;
  readonly budget: CallBudget;
  readonly remote: boolean;
  readonly touchscreen: boolean;
}

function gesture(budget: CallBudget): { readonly signal: AbortSignal; readonly check: () => void } {
  return { signal: budget.call.signal, check: () => budget.check() };
}

class TabBudget extends CallBudget {
  constructor(
    private readonly page: CdpPage,
    call: EngineCall,
    label: string,
    translate: CallFailureTranslation,
  ) {
    super(call, label, translate);
  }

  override send<T>(input: () => Promise<T>): Promise<T> {
    if (!this.sent && this.page.isClosed()) {
      this.check();
      throw new EngineError('INVALID_STATE', `${this.label}: the tab closed before the input went out`, { retryable: false });
    }

    return super.send(input);
  }
}

async function currentMatch(page: CdpPage, registry: CdpRefRegistry, home: RefHome, deadline: Deadline, signal: AbortSignal): Promise<Pick<RefHome, 'frameId' | 'registryId'>> {
  const { unique } = home;
  if (unique === undefined) return home;
  const { homes = [] } = await locate(page, unique.expression, {
    registry,
    settings: unique.settings,
    deadline: Date.now() + Math.max(1, deadline.remaining()),
    signal,
    store: false,
  }).catch((cause: unknown) => {
    if (cause instanceof EngineError && cause.code === 'FRAME_NOT_FOUND') throw stale('the frame the element was in changed before the action ran', cause);
    throw cause;
  });
  const [match] = homes;
  if (homes.length !== 1 || match === undefined) {
    throw stale(homes.length > 1 ? 'the locator now matches more than one element' : 'the located element changed before the action ran');
  }
  return match;
}

async function verifyUnique(page: CdpPage, registry: CdpRefRegistry, home: RefHome, deadline: Deadline, signal: AbortSignal): Promise<void> {
  const match = await currentMatch(page, registry, home, deadline, signal);
  if (match.frameId !== home.frameId || match.registryId !== home.registryId) throw stale('the located element changed before the action ran');
}

export function performOnNode(page: CdpPage, registry: CdpRefRegistry, ref: NodeRef, action: LocatorAction, call: EngineCall, options?: { readonly remote?: boolean; readonly touchscreen?: boolean }): Promise<void> {
  const budget = new TabBudget(page, call, action.kind, (cause, _label, committed) => classifyCdpActionError(cause, action, committed));
  const touchscreen = options?.touchscreen === true;
  return budget.run(async () => {
    if (action.kind === 'swipe' && ref.id === ROOT_NODE_ID) return touchscreen ? touchSwipePage(page, budget, action) : swipeViewport(page, budget, action);
    const home = registry.lookup(ref);
    const step: Step = { page, frameId: home.frameId, registryId: home.registryId, call: budget.call, deadline: budget.waits, registry, home, budget, remote: options?.remote === true, touchscreen };
    if (action.kind === 'scrollTo' && ref.id === ROOT_NODE_ID) return scrollTo(step, action, true);
    await verifyUnique(page, registry, home, budget.waits, budget.call.signal);
    return act(step, action);
  });
}

async function withHandle(step: Step, run: (objectId: string) => Promise<void>, chooser?: { frameId: string; backendNodeId: number }): Promise<void> {
  const objectGroup = newObjectGroup();
  const frameId = chooser?.frameId ?? step.frameId;
  try {
    const objectId = chooser === undefined
      ? await step.page.resolveRegistryId(frameId, step.registryId, objectGroup)
      : await step.page.resolveBackendNode(frameId, chooser.backendNodeId, objectGroup);
    await run(objectId);
  } finally {
    step.page.releaseGroup(frameId, objectGroup);
  }
}

async function sendOp<K extends keyof NodeOps>(
  budget: CallBudget,
  target: Pick<NodeTarget, 'page' | 'frameId' | 'registryId'> | { readonly page: CdpPage; readonly frameId: string; readonly objectId: string },
  name: K,
  ...args: Parameters<NodeOps[K]>
): Promise<Awaited<ReturnType<NodeOps[K]>>> {
  const alreadySent = budget.sent;
  try {
    const dispatch = <T>(input: () => Promise<T>): Promise<T> => budget.send(input);
    return 'objectId' in target
      ? await target.page.callNodeOp(target.frameId, target.objectId, name, args, dispatch)
      : await target.page.callRegistryOp(target.frameId, target.registryId, name, args, dispatch);
  } catch (cause) {
    if (!alreadySent && isPreMutationDetached(cause)) budget.withdraw();
    throw cause;
  }
}

async function followLabel(step: Step): Promise<Step> {
  const controlId = await step.page.followLabel(step.frameId, step.registryId);
  return controlId === null ? step : { ...step, registryId: controlId };
}

function act(step: Step, action: LocatorAction): Promise<void> {
  switch (action.kind) {
    case 'tap':
    case 'doubleTap':
    case 'secondaryTap':
    case 'multiTap':
      return tap(step, action);
    case 'hover':
      return hover(step);
    case 'longPress':
      return step.touchscreen ? touchLongPressNode(step, action.durationMs) : longPressNode(step, action.durationMs);
    case 'focus':
      return focus(step);
    case 'blur':
      return waitReady(step, 'checkConnected').then(() => sendOp(step.budget, step, 'blur'));
    case 'scrollIntoView':
      return scrollIntoView(step);
    case 'fill':
    case 'clear':
      return followLabel(step).then((target) => fill(target, action.kind === 'fill' ? action.value : ''));
    case 'check':
    case 'uncheck':
      return setChecked(step, action.kind === 'check');
    case 'press':
      return press(step, action.key);
    case 'selectOption':
      return followLabel(step).then((target) => selectOption(target, action));
    case 'setInputFiles':
      return step.remote ? readForRemote(resolvePaths(action.paths)).then((upload) => setInputFiles(step, upload)) : setInputFiles(step, resolvePaths(action.paths));
    case 'setInputFilePayloads':
      return setInputFiles(step, { kind: 'payloads', files: action.files.map((file) => ({ name: file.name, mimeType: file.mimeType, base64: Buffer.from(file.buffer).toString('base64') })) });
    case 'dragTo':
      return step.touchscreen ? touchDragTo(step, action) : dragTo(step, action);
    case 'swipe':
      return step.touchscreen ? touchSwipeNode(step, action) : swipeNode(step, action);
    case 'scrollTo':
      return scrollTo(step, action, false);
  }
}

export function performAtPoint(page: CdpPage, point: ViewportPoint, action: PointerAction, call: EngineCall, touchscreen = false): Promise<void> {
  const label = `${action.kind} at point`;
  const budget = new TabBudget(page, call, label, classifyCdpInputError);
  return budget.run(async () => {
    const at = whole(point);
    switch (action.kind) {
      case 'tap':
        return touchscreen && action.pointer !== 'mouse' ? touchTap(page, budget, at, 1) : click(page, budget, at, {});
      case 'doubleTap':
        return touchscreen ? touchTap(page, budget, at, 2) : click(page, budget, at, { clickCount: 2 });
      case 'secondaryTap':
        return click(page, budget, at, { button: 'right' });
      case 'hover':
        return budget.send(() => page.mouse.move(at.x, at.y));
      case 'longPress':
        return touchscreen ? touchLongPress(page, budget, () => Promise.resolve(at), action.durationMs) : longPress(page, budget, at, action.durationMs);
      case 'dragTo':
        if (touchscreen) return touchDrag(page, budget, { from: at, to: whole(action.target) }, { holdMs: DRAG_HOLD_MS });
        return pointerDrag(page, budget, at, () => Promise.resolve(whole(action.target)));
      case 'swipeTo': {
        const to = whole(action.target);
        if (!touchscreen) return pointerDrag(page, budget, at, () => Promise.resolve(to), action.durationMs ?? 0);
        if (Math.hypot(to.x - at.x, to.y - at.y) < MIN_TOUCH_SWIPE_PX / (await zoomOf(page))) throw notActionable('the requested touch swipe path is too short for Chromium to read as a pan');
        return touchDrag(page, budget, { from: at, to }, { durationMs: action.durationMs ?? SWIPE_TO_MS });
      }
      case 'swipe':
        if (touchscreen) return touchSwipePage(page, budget, action, at);
        return swipeAt(page, budget, at, action);
    }
  });
}

export function dispatchTypeText(page: CdpPage, { text, replace }: EngineTypeOptions, call: EngineCall): Promise<void> {
  const budget = new TabBudget(page, call, 'keyboard.type', classifyCdpInputError);
  return budget.run(async () => {
    const objectGroup = newObjectGroup();
    const focused = await requireEditableFocus(page, objectGroup);
    try {
      if (replace === true) {
        if (!(await sendOp(budget, { page, frameId: focused.frameId, objectId: focused.objectId }, 'selectAll'))) throw lostFocus();
        await budget.send(() => page.keyboard.press('Delete', gesture(budget)));
      }
      await budget.send(() => page.keyboard.type(text, gesture(budget)));
    } finally {
      page.releaseGroup(focused.frameId, objectGroup);
    }
  });
}

export function pressKey(page: CdpPage, { key, modifiers = [] }: EnginePressOptions, call: EngineCall): Promise<void> {
  const budget = new TabBudget(page, call, 'keyboard.press', classifyCdpInputError);
  return budget.run(() => budget.send(() => page.keyboard.press(chord(key, modifiers), gesture(budget))));
}

function chord(key: string, modifiers: readonly KeyModifier[]): string {
  return [...modifiers, key].join('+');
}

async function tap(step: Step, action: ActionOf<'tap' | 'doubleTap' | 'secondaryTap' | 'multiTap'>): Promise<void> {
  const taps = action.kind === 'multiTap' ? action.count : 1;
  const clickCount = action.kind === 'doubleTap' ? 2 : taps;
  const modifiers = action.modifiers ?? [];
  if (step.touchscreen && action.kind !== 'secondaryTap' && action.pointer !== 'mouse') return touchTapNode(step, clickCount, modifiers);
  await clickNode(step, await actionableTarget(step, true), { clickCount, button: action.kind === 'secondaryTap' ? 'right' : 'left', modifiers });
}

async function primaryTap(step: Step, skip?: () => Promise<boolean>): Promise<void> {
  if (step.touchscreen) return touchTapNode(step, 1, [], skip);
  const target = await actionableTarget(step, true);
  if (skip !== undefined && (await skip())) return;
  await clickNode(step, target, {});
}

async function focus(step: Step): Promise<void> {
  await waitReady(step, 'checkConnected');
  await focusNode(step, false);
}

async function focusNode(step: Step, resetSelection: boolean): Promise<void> {
  const first = !step.budget.sent;
  const outcome = await sendOp(step.budget, step, 'focus', resetSelection);
  if (outcome === 'moved') throw lostFocus();
  if (outcome === 'replaced') {
    if (first) step.budget.withdraw();
    throw stale('the app replaced the element as it took focus');
  }
}

async function scrollIntoView(step: Step): Promise<void> {
  const noBox = 'it lays out no box (display: none, or not in the page)';
  let reason = noBox;
  await pollCondition({
    deadline: step.deadline,
    signal: step.call.signal,
    negated: false,
    evaluate: async () => {
      const { box, moving } = await op(step, 'stableBox');
      if (box === null) {
        reason = noBox;
        step.budget.check();
        return op(step, 'scrollIntoViewIfNeeded');
      }
      if (moving) {
        reason = 'it is still moving';
        return false;
      }
      const frame = step.page.frame(step.frameId);
      if (frame === undefined) throw new EngineError('NODE_STALE', 'the frame the element is in went away', { retryable: true });
      return withHandle(step, (objectId) => step.budget.send(() => frame.session.send('DOM.scrollIntoViewIfNeeded', { objectId }))).then(() => true, (cause: unknown) => {
        if (!(cause instanceof Error) || !/layout object/i.test(cause.message)) throw cause;
        step.budget.check();
        return op(step, 'scrollIntoViewIfNeeded');
      });
    },
    onTimeout: () => notActionable(`the element cannot be scrolled into view: ${reason}`),
  });
}

async function fill(step: Step, value: string): Promise<void> {
  const { budget, page } = step;
  await waitReady(step, 'checkEditable');
  const inSubframe = step.frameId !== page.mainFrame;
  const outcome = await sendOp(budget, step, 'fillValue', value);
  if (outcome.kind === 'set') {
    if (!outcome.result.ok) throw notActionable(outcome.result.reason);
    return;
  }
  if (outcome.kind === 'lostFocus') throw lostFocus();
  if (outcome.kind === 'inserted') return;
  if (inSubframe) {
    const ancestor = await page.checkFrameAncestors(step.frameId);
    if (!ancestor.ok) throw notActionable(`the element cannot take the action: ${ancestor.reason}`);
  }
  if (outcome.kind === 'applySet') {
    const committed = await sendOp(budget, step, 'commitSetValue', outcome.value);
    if (!committed.ok) throw notActionable(committed.reason);
    return;
  }
  if (value === '') await budget.send(() => page.keyboard.press('Delete', gesture(budget)));
  else await budget.send(() => page.keyboard.insertText(value));
}

const CHECKED_BINDING = '__e2e_checked';

const checkedBindings = new WeakMap<Session, Promise<void>>();

function ensureCheckedBinding(session: Session): Promise<void> {
  let pending = checkedBindings.get(session);
  if (pending === undefined) {
    pending = session.send('Runtime.addBinding', { name: CHECKED_BINDING, executionContextName: WORLD_NAME }).catch((cause: unknown) => {
      if (checkedBindings.get(session) === pending) checkedBindings.delete(session);
      throw cause;
    });
    checkedBindings.set(session, pending);
  }
  return pending;
}

let watches = 0;

async function watchChecked(control: Step): Promise<{ readonly reported: () => boolean | undefined; readonly stop: () => void }> {
  const { page, frameId } = control;
  const frame = page.frame(frameId);
  if (frame === undefined) throw stale('the frame the element is in went away');
  const { session } = frame;
  control.budget.check();
  const id = String(++watches);
  let reported: boolean | undefined;
  let cleanupId: string | undefined;
  let stopped = false;
  const unsubscribe = session.on('Runtime.bindingCalled', (event) => {
    if (event.name !== CHECKED_BINDING) return;
    if (event.payload === `${id}:1`) reported = true;
    else if (event.payload === `${id}:0`) reported = false;
  });
  const { signal } = control.call;
  const tearDown = (handle: string): void => {
    if (page.isClosed()) return;
    if (reported !== undefined) {
      page.releaseObject(session, handle);
      return;
    }
    void session.send('Runtime.callFunctionOn', {
      objectId: handle,
      functionDeclaration: 'function() { this(); }',
      returnByValue: true,
    }).catch(() => undefined).finally(() => page.releaseObject(session, handle));
  };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort', stop);
    unsubscribe();
    if (cleanupId === undefined) return;
    const handle = cleanupId;
    cleanupId = undefined;
    tearDown(handle);
  };
  signal.addEventListener('abort', stop, { once: true });
  const objectGroup = newObjectGroup();
  try {
    await ensureCheckedBinding(session);
    const executionContextId = await page.ensureIsolatedWorld(frameId);
    const backendNodeId = await page.backendNodeOf(frameId, await page.resolveRegistryId(frameId, control.registryId, objectGroup));
    const { object } = await session.send('DOM.resolveNode', { backendNodeId, executionContextId, objectGroup });
    if (object.objectId === undefined) throw stale(`node ${control.registryId} is no longer in the page`);
    control.budget.check();
    const cleanup = await page.callFunction(
      frameId,
      reportChecked.toString(),
      [{ objectId: object.objectId }, { value: CHECKED_BINDING }, { value: id }, { value: Math.max(1, control.budget.deadline.remaining()) }],
      { world: 'isolated', returnByValue: false },
    );
    if (stopped && cleanup.objectId !== undefined) tearDown(cleanup.objectId);
    else cleanupId = cleanup.objectId;
  } catch (cause) {
    stop();
    throw cause;
  } finally {
    page.releaseGroup(frameId, objectGroup);
  }
  return { reported: () => reported, stop };
}

async function setChecked(step: Step, want: boolean): Promise<void> {
  const { page, budget } = step;
  const verb = want ? 'check' : 'uncheck';
  const control = await followLabel(step);
  const initial = await op(control, 'checkState', want);
  if (initial.kind === 'none') throw notActionable(`Not a checkbox or radio button: the element has no checked state to ${verb}`);
  if (initial.kind === 'already') return;
  if (initial.kind === 'radio') throw notActionable('uncheck cannot clear a radio button; select another radio in its group');
  if (control !== step) await waitReady(control, 'checkControlEnabled');
  const unchanged = (detail = ''): EngineError => notActionable(`${verb} clicked the control but its checked state did not change${detail}`);
  const watch = initial.native ? await watchChecked(control) : undefined;
  const tabClosed = (): boolean => page.isClosed() && !page.connection.isClosed();
  const closedFailure = (): EngineError => watch?.reported() === undefined
    ? notActionable(`${verb} clicked the control, but its tab closed before its checked state could be read`)
    : unchanged(' before its tab closed');
  try {
    try {
      await primaryTap(step, async () => (await op(control, 'checkState', want)).kind === 'already');
    } catch (cause) {
      if (!tabClosed() || !budget.sent) throw cause;
      if (watch?.reported() === want) return;
      throw closedFailure();
    }
    let first = true;
    await pollCondition({
      deadline: step.deadline,
      signal: step.call.signal,
      negated: false,
      evaluate: async () => {
        const firstRead = first;
        first = false;
        try {
          return (await op(control, 'readChecked')) === want;
        } catch (cause) {
          if (control.frameId !== page.mainFrame && !page.isClosed() && (isStaleProtocolError(cause) || isDisconnectedError(cause))) {
            await page.session.send('Runtime.evaluate', { expression: '0', returnByValue: true }).catch(() => undefined);
          }
          if (tabClosed()) {
            if (!firstRead) throw unchanged(' before its tab closed');
            if (watch?.reported() === want) return true;
            throw closedFailure();
          }
          if (!isStaleProtocolError(cause) && !isDetached(cause)) throw cause;
          if (firstRead) return true;
          throw unchanged(' before the control was replaced');
        }
      },
      onTimeout: () => unchanged(),
    });
  } finally {
    watch?.stop();
  }
}

function isDetached(cause: unknown): boolean {
  return cause instanceof Error && /detached|not in the document|no longer in the/i.test(cause.message);
}

async function press(step: Step, key: string): Promise<void> {
  await waitReady(step, 'checkConnected');
  await focusNode(step, true);
  await step.budget.send(() => step.page.afterAction(
    () => step.page.keyboard.press(key, gesture(step.budget)),
    Math.max(1, step.deadline.remaining()),
    step.call.signal,
  ));
}

async function selectOption(step: Step, action: ActionOf<'selectOption'>): Promise<void> {
  const option = typeof action.value === 'string' ? { label: action.value } : action.value;
  await waitReady(step, 'checkSelect', option);
  const outcome = await sendOp(step.budget, step, 'selectOption', option);
  if (!outcome.ok) throw notActionable(outcome.reason);
}

interface FilePayload {
  readonly name: string;
  readonly mimeType: string;
  readonly base64: string;
  readonly lastModified?: number;
  readonly relativePath?: string;
}

type Upload =
  | { readonly kind: 'paths'; readonly paths: readonly string[]; readonly directory: boolean; readonly carried?: readonly FilePayload[] }
  | { readonly kind: 'payloads'; readonly files: readonly FilePayload[] };

function resolvePaths(paths: readonly string[]): Upload & { readonly kind: 'paths' } {
  let directories = 0;
  const resolved = paths.map((file) => {
    const absolute = path.resolve(file);
    try {
      if (statSync(absolute).isDirectory()) directories += 1;
    } catch (cause) {
      throw new TestError('INVALID_ARGUMENT', `setInputFiles path does not exist or is under a directory the runner cannot search: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
    return absolute;
  });
  if (directories > 1) throw new TestError('INVALID_ARGUMENT', 'setInputFiles: Multiple directories are not supported');
  if (directories === 1 && resolved.length > 1) throw new TestError('INVALID_ARGUMENT', 'setInputFiles: File paths must be all files or a single directory');
  return { kind: 'paths', paths: resolved, directory: directories === 1 };
}

async function collectDirectoryFiles(rootDir: string): Promise<{ readonly file: string; readonly relativePath: string }[]> {
  const rootName = path.basename(rootDir);
  const out: { readonly file: string; readonly relativePath: string }[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    const entries = (await readdir(dir, { withFileTypes: true })).toSorted((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const rel = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await walk(full, rel);
      else if (entry.isFile() || (entry.isSymbolicLink() && (await stat(full)).isFile())) out.push({ file: full, relativePath: rel });
    }
  };
  await walk(rootDir, rootName);
  return out;
}

async function readForRemote(upload: Upload & { readonly kind: 'paths' }): Promise<Upload> {
  const entries: { readonly file: string; readonly relativePath?: string }[] = upload.directory
    ? await collectDirectoryFiles(upload.paths[0]!)
    : upload.paths.map((file) => ({ file }));
  let bytes = 0;
  const carried: FilePayload[] = [];
  const tooLarge = (): TestError => new TestError('INVALID_ARGUMENT', `setInputFiles: the files are larger than the ${MAX_REMOTE_UPLOAD_BYTES / (1024 * 1024)} MB one upload carries to a browser on another machine`);
  for (const { file, relativePath } of entries) {
    let info: Awaited<ReturnType<typeof stat>>;
    let content: Buffer;
    try {
      info = await stat(file);
      if (bytes + info.size > MAX_REMOTE_UPLOAD_BYTES) throw tooLarge();
      content = await readFile(file);
    } catch (cause) {
      if (cause instanceof TestError) throw cause;
      throw new TestError('INVALID_ARGUMENT', `setInputFiles could not read ${file}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
    bytes += content.byteLength;
    if (bytes > MAX_REMOTE_UPLOAD_BYTES) throw tooLarge();
    carried.push({
      name: path.basename(file),
      mimeType: mimeTypeForPath(file) ?? '',
      base64: content.toString('base64'),
      lastModified: Math.trunc(info.mtimeMs),
      ...(relativePath === undefined ? {} : { relativePath }),
    });
  }
  return { ...upload, carried };
}

async function setInputFiles(step: Step, upload: Upload): Promise<void> {
  const count = upload.kind === 'paths' ? upload.paths.length : upload.files.length;
  const labelled = await followLabel(step);
  let target = step;
  if (labelled !== step) {
    const labelledState = await op(labelled, 'fileInputState', count);
    if (labelledState.kind !== 'chooser') target = labelled;
  }
  let reason = '';
  let state: 'chooser' | 'ready' | undefined;
  await pollCondition({
    deadline: step.deadline,
    signal: step.call.signal,
    negated: false,
    evaluate: async () => {
      const checked = await op(target, 'fileInputState', count);
      if (checked.kind === 'notReady') {
        reason = checked.reason;
        return false;
      }
      if (checked.kind === 'invalid') throw new TestError('INVALID_ARGUMENT', `setInputFiles: ${checked.reason}`);
      state = checked.kind;
      return true;
    },
    onTimeout: () => notActionable(`the element cannot take the action: ${reason}`),
  });
  if (state === 'chooser') {
    return step.page.withFileChooser(
      () => primaryTap(step),
      ({ frameId, backendNodeId, mode }) => {
        if (count > 1 && mode === 'selectSingle') throw new TestError('INVALID_ARGUMENT', 'setInputFiles: Non-multiple file input can only accept single file');
        return withHandle(step, (objectId) => attach(step.budget, { page: step.page, frameId, objectId }, upload, false), { frameId, backendNodeId: backendNodeId ?? -1 });
      },
      Math.max(1, step.deadline.remaining()),
      step.call.signal,
    );
  }
  await withHandle(target, (objectId) => attach(step.budget, { page: target.page, frameId: target.frameId, objectId }, upload, true));
}

async function attach(budget: CallBudget, input: { page: CdpPage; frameId: string; objectId: string }, upload: Upload, inDocument: boolean): Promise<void> {
  if (upload.kind === 'payloads') {
    if (upload.files.length === 0) {
      await sendOp(budget, input, 'clearFiles', inDocument);
      return;
    }
    budget.check();
    const takesDirectory = await op(input, 'takesDirectory');
    if (takesDirectory) throw new TestError('INVALID_ARGUMENT', 'setInputFiles: [webkitdirectory] input requires passing a path to a directory');
    await sendOp(budget, input, 'setFiles', upload.files, inDocument);
    return;
  }
  if (upload.paths.length === 0) {
    await sendOp(budget, input, 'clearFiles', inDocument);
    return;
  }
  budget.check();
  const takesDirectory = await op(input, 'takesDirectory');
  if (upload.directory && !takesDirectory) throw new TestError('INVALID_ARGUMENT', 'setInputFiles: File input does not support directories, pass individual files instead');
  if (!upload.directory && takesDirectory) throw new TestError('INVALID_ARGUMENT', 'setInputFiles: [webkitdirectory] input requires passing a path to a directory');
  const { carried } = upload;
  if (carried !== undefined) {
    await sendOp(budget, input, 'setFiles', carried, inDocument);
    return;
  }
  const frame = input.page.frame(input.frameId);
  if (frame === undefined) throw new EngineError('NODE_STALE', 'the frame the file input is in went away', { retryable: true });
  if (upload.directory) {
    const armed = frame.session.send('Runtime.callFunctionOn', {
      objectId: input.objectId,
      functionDeclaration: `function () {
        const events = ['input', 'change', 'cancel'];
        this.__e2eDirDone = new Promise((resolve) => {
          const onDone = () => { cleanup(); resolve(true); };
          const cleanup = () => {
            for (const type of events) this.removeEventListener(type, onDone, true);
          };
          for (const type of events) this.addEventListener(type, onDone, true);
          this.__e2eDirCleanup = cleanup;
        });
      }`,
      returnByValue: true,
    });
    await armed;
    try {
      await budget.send(() => frame.session.send('DOM.setFileInputFiles', { files: [...upload.paths], objectId: input.objectId }));
      await budget.send(() => frame.session.send('Runtime.callFunctionOn', {
        objectId: input.objectId,
        functionDeclaration: 'function () { return this.__e2eDirDone; }',
        awaitPromise: true,
        returnByValue: true,
      }));
    } finally {
      await frame.session.send('Runtime.callFunctionOn', {
        objectId: input.objectId,
        functionDeclaration: 'function () { this.__e2eDirCleanup?.(); delete this.__e2eDirCleanup; delete this.__e2eDirDone; }',
        returnByValue: true,
      }).catch(() => undefined);
    }
    return;
  }
  await budget.send(() => frame.session.send('DOM.setFileInputFiles', { files: [...upload.paths], objectId: input.objectId }));
}

interface DropTarget {
  readonly node: NodeTarget;
  readonly found: ActionableTarget;
}

async function dropTarget(step: Step, home: RefHome, scroll = true): Promise<DropTarget> {
  try {
    const { frameId, registryId } = await currentMatch(step.page, step.registry, home, step.deadline, step.call.signal);
    const node: NodeTarget = { page: step.page, frameId, registryId, call: step.call, deadline: step.deadline };
    return { node, found: await actionableTarget(node, false, { scroll }) };
  } catch (cause) {
    if (!(cause instanceof EngineError)) throw cause;
    const reason = `the drop target ${cause.message.replace(/^the element /, '')}`;
    if (step.budget.sent && (cause.code === 'NOT_ACTIONABLE' || cause.code === 'NODE_STALE')) {
      throw new EngineError('ACTION_MAY_HAVE_COMMITTED', `${reason}, and the source was already pressed`, { retryable: false, cause });
    }
    if (cause.code === 'NOT_ACTIONABLE') throw new EngineError('NOT_ACTIONABLE', reason, { retryable: false, cause });
    throw cause;
  }
}

async function dropTargetShown(step: Step, home: RefHome): Promise<boolean> {
  const { frameId, registryId } = await currentMatch(step.page, step.registry, home, step.deadline, step.call.signal);
  return (await op({ page: step.page, frameId, registryId }, 'checkVisible')).ok;
}

async function dragTo(step: Step, action: ActionOf<'dragTo'>): Promise<void> {
  const { page, budget, registry } = step;
  const otherHome = registry.lookup(action.target);
  let source = await actionableTarget(step, true);
  await moveOverNode(step, source);
  if (await dropTargetShown(step, otherHome)) {
    await dropTarget(step, otherHome);
    source = await actionableTarget(step, true);
    await moveOverNode(step, source);
  }
  let before: DropTarget | undefined;
  const target = async (): Promise<ViewportPoint> => {
    before = await dropTarget(step, otherHome);
    return before.found.point;
  };
  await pointerDrag(
    page,
    budget,
    source.point,
    async () => {
      let preview: Awaited<ReturnType<NodeOps['dragTargetPreview']>>;
      let other: NodeTarget;
      try {
        const { frameId, registryId } = await currentMatch(page, registry, otherHome, step.deadline, step.call.signal);
        other = { page, frameId, registryId, call: step.call, deadline: step.deadline };
        preview = await op(other, 'dragTargetPreview');
      } catch (cause) {
        if (budget.sent && cause instanceof EngineError && (cause.code === 'NOT_ACTIONABLE' || cause.code === 'NODE_STALE')) {
          throw new EngineError('ACTION_MAY_HAVE_COMMITTED', `the drop target ${cause.message.replace(/^the element /, '')}, and the source was already pressed`, { retryable: false, cause });
        }
        throw cause;
      }
      const view = preview.view;
      const destBox = preview.box;
      const localCenter = destBox === null ? undefined : { x: destBox.x + destBox.width / 2, y: destBox.y + destBox.height / 2 };
      const inMainFrame = other.frameId === page.mainFrame;
      let offset: { readonly x: number; readonly y: number; readonly hit: boolean } | undefined;
      if (localCenter !== undefined) offset = inMainFrame ? { x: 0, y: 0, hit: true } : await page.frameOffset(other.frameId, localCenter);
      if (!inMainFrame && localCenter !== undefined && offset === undefined) {
        throw new EngineError('ACTION_MAY_HAVE_COMMITTED', 'the frame the drop target is in went away, and the source was already pressed', { retryable: false });
      }
      const visibleWithoutScroll = view.ratio >= 1 && (inMainFrame || offset?.hit === true);
      if (!visibleWithoutScroll) {
        const viewport = await page.viewportSize();
        const stepToward = (origin: number, delta: number, limit: number): number => {
          const away = origin >= 10 ? -1 : 1;
          const dir = delta === 0 ? away : Math.sign(delta);
          const candidate = origin + dir * 10;
          return candidate >= 0 && candidate < limit ? candidate : origin - dir * 10;
        };
        let start: ViewportPoint;
        if (localCenter !== undefined && offset !== undefined) {
          const dx = localCenter.x + offset.x - source.point.x;
          const dy = localCenter.y + offset.y - source.point.y;
          start = Math.abs(dx) >= Math.abs(dy)
            ? whole({ x: stepToward(source.point.x, dx, viewport.width), y: source.point.y })
            : whole({ x: source.point.x, y: stepToward(source.point.y, dy, viewport.height) });
        } else {
          start = whole({ x: stepToward(source.point.x, 1, viewport.width), y: source.point.y });
        }
        await budget.send(() => page.mouse.move(start.x, start.y, gesture(budget)));
      }
      return target();
    },
    undefined,
    async () => {
      if (before === undefined) return target();
      const { node, found } = before;
      const still = await op(node, 'hitTest', found.local.x, found.local.y).catch(() => undefined);
      if (still?.ok !== true) return target();
      const placed = await toPage(page, node.frameId, found.local).catch(() => undefined);
      if (placed?.hit !== true) return target();
      const now = whole(placed.point);
      return now.x === found.point.x && now.y === found.point.y ? found.point : target();
    },
  );
}

async function swipeNode(step: Step, action: ActionOf<'swipe'>): Promise<void> {
  const found = await actionableTarget(step, 'swipe');
  const box: Box | null = found.ownBox;
  if (box === null) throw notActionable('the element has no box on screen to swipe');
  await wheel(step.page, step.budget, action.direction === 'up' || action.direction === 'down' ? box.height : box.width, action, found.point);
}

async function scrollTo(step: Step, action: ActionOf<'scrollTo'>, page: boolean): Promise<void> {
  const { edge } = action;
  if (!page) await waitReady(step, 'checkVisible');
  let jumps = 0;
  let firstExtent: number | undefined;
  let grew = false;
  const outOfBudget = (): EngineError => scrollTimeout(edge, jumps, grew);
  let group: string | undefined;
  let containerId: string | undefined;
  const release = (): void => {
    if (group !== undefined) step.page.releaseGroup(step.frameId, group);
    group = undefined;
    containerId = undefined;
  };
  try {
    for (;;) {
      if (containerId === undefined) {
        step.call.signal.throwIfAborted();
        if (step.budget.deadline.remaining() < MIN_JUMP_MS) throw outOfBudget();
        group = newObjectGroup();
        const startId = await step.page.resolveRegistryId(step.frameId, step.registryId, group);
        const found = await step.page.callNodeOpForObject(step.frameId, startId, 'findScrollContainer', group, [edge, page]);
        if (found === null) return;
        containerId = found;
      }
      if (step.budget.deadline.remaining() < MIN_JUMP_MS) throw outOfBudget();
      step.call.signal.throwIfAborted();
      const result = await op({ page: step.page, frameId: step.frameId, objectId: containerId }, 'scrollToEdge', edge);
      if (result.state === 'settled') return;
      if (result.state === 'detached') {
        release();
        continue;
      }
      jumps += 1;
      firstExtent ??= result.from;
      if (result.extent > firstExtent) grew = true;
    }
  } finally {
    release();
  }
}

interface ClickOptions {
  readonly clickCount?: number;
  readonly button?: MouseButton;
  readonly modifiers?: readonly KeyModifier[];
}

async function click(page: CdpPage, budget: CallBudget, at: ViewportPoint, options: ClickOptions): Promise<void> {
  const { clickCount = 1, button = 'left', modifiers = [] } = options;
  await budget.send(() => page.afterAction(
    () => page.mouse.click(at.x, at.y, { clickCount, button, modifiers, ...gesture(budget) }),
    Math.max(1, budget.waits.remaining()),
    budget.call.signal,
  ));
}

async function clickNode(step: Step, target: ActionableTarget, options: ClickOptions): Promise<void> {
  const { page, budget } = step;
  const { point } = target;
  const modifiers = options.modifiers ?? [];
  const run = async (): Promise<void> => {
    let moved = false;
    if (!page.mouse.isAt(point.x, point.y)) {
      budget.check();
      await page.mouse.move(point.x, point.y, gesture(budget));
      moved = true;
    }
    if (moved || modifiers.length > 0) await confirmUnderPointer(step, target);
    await click(page, budget, point, { ...options, modifiers: [] });
  };
  if (modifiers.length === 0) return run();
  await page.keyboard.withModifiers(modifiers, gesture(budget), run, true);
}

async function holding<T>(page: CdpPage, budget: CallBudget, down: () => Promise<void>, held: (release: (cancel?: boolean) => Promise<void>) => Promise<T>): Promise<T> {
  const { mouse } = page;
  const { signal } = budget.call;
  let pressed = false;
  let releasing: Promise<void> | undefined;
  const release = (cancel = false): Promise<void> => {
    if (releasing === undefined && pressed && mouse.holds('left')) releasing = mouse.up({ cancel });
    return releasing ?? Promise.resolve();
  };
  const end = (): void => void release(true).catch(() => undefined);
  signal.addEventListener('abort', end, { once: true });
  const timer = setTimeout(end, Math.max(0, budget.deadline.remaining()));
  try {
    await budget.send(() => {
      pressed = true;
      return down();
    });
    const result = await held(release);
    await release();
    return result;
  } catch (cause) {
    await release(true).catch(() => undefined);
    throw cause;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', end);
  }
}

async function hover(step: Step): Promise<void> {
  const target = await actionableTarget(step, false);
  step.budget.check();
  await step.page.mouse.move(target.point.x, target.point.y, gesture(step.budget));
  const before = target.ownBox;
  const after = before === null ? null : await op(step, 'box');
  if (before !== null && after !== null && sameBox(before, after) && !(await frameMoved(step, target))) return;
  await confirmUnderPointer(step, target, false);
}

async function frameMoved(step: Step, target: ActionableTarget): Promise<boolean> {
  if (step.frameId === step.page.mainFrame) return false;
  const now = whole((await toPage(step.page, step.frameId, target.local)).point);
  return now.x !== target.point.x || now.y !== target.point.y;
}

function sameBox(a: Box, b: Box): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

async function moveOverNode(step: Step, target: ActionableTarget): Promise<void> {
  const { point } = target;
  if (step.page.mouse.isAt(point.x, point.y)) return;
  step.budget.check();
  await step.page.mouse.move(point.x, point.y, gesture(step.budget));
  await confirmUnderPointer(step, target);
}

async function longPressNode(step: Step, durationMs: number | undefined): Promise<void> {
  const target = await actionableTarget(step, true);
  await moveOverNode(step, target);
  const { page, budget } = step;
  await page.afterAction(
    () => longPress(page, budget, target.point, durationMs),
    Math.max(1, budget.waits.remaining()),
    budget.call.signal,
  );
}

async function longPress(page: CdpPage, budget: CallBudget, at: ViewportPoint, durationMs = DEFAULT_LONG_PRESS_MS): Promise<void> {
  const { mouse } = page;
  const down = () => (mouse.isAt(at.x, at.y) ? mouse.down() : mouse.downAt(at.x, at.y));
  await holding(page, budget, down, async () => {
    const time = Math.min(durationMs, Math.max(0, budget.deadline.remaining() - RELEASE_MARGIN_MS));
    await sleep(time, budget.call.signal);
    if (time < durationMs) throw new EngineError('OPERATION_TIMEOUT', `the press was released after ${Math.round(time)}ms of ${durationMs}ms: the step's timeout ran out`, { retryable: false });
  });
  budget.check();
}

async function pointerDrag(
  page: CdpPage,
  budget: CallBudget,
  from: ViewportPoint,
  target: () => Promise<ViewportPoint>,
  durationMs?: number,
  confirmTarget?: () => Promise<ViewportPoint>,
): Promise<void> {
  const { mouse } = page;
  const down = () => (mouse.isAt(from.x, from.y) ? mouse.down() : mouse.downAt(from.x, from.y));
  await holding(page, budget, down, async (release) => {
    const initial = whole(await target());
    if (durationMs === undefined) {
      const middle = whole({ x: (from.x + initial.x) / 2, y: (from.y + initial.y) / 2 });
      await budget.send(() => mouse.move(middle.x, middle.y, gesture(budget)));
      const to = confirmTarget === undefined ? initial : whole(await confirmTarget());
      await budget.send(() => mouse.move(to.x, to.y, gesture(budget)));
      await budget.send(() => release());
      return;
    }
    const to = initial;
    const steps = Math.max(2, Math.round(durationMs / FRAME_MS));
    const startedAt = performance.now();
    for (let index = 1; index <= steps; index += 1) {
      const due = startedAt + (durationMs * index) / steps;
      await sleep(Math.max(0, due - performance.now()), budget.call.signal);
      await budget.send(() => mouse.move(from.x + ((to.x - from.x) * index) / steps, from.y + ((to.y - from.y) * index) / steps, gesture(budget)));
    }
  });
}

async function swipeViewport(page: CdpPage, budget: CallBudget, action: ActionOf<'swipe'>): Promise<void> {
  const viewport = await page.viewportSize();
  await swipeAt(page, budget, whole({ x: viewport.width / 2, y: viewport.height / 2 }), action);
}

async function swipeAt(page: CdpPage, budget: CallBudget, point: ViewportPoint, action: { readonly direction: ScrollDirection; readonly distance: number; readonly continuation?: boolean }): Promise<void> {
  if (!(action.continuation === true && page.mouse.isAt(point.x, point.y) && page.mouse.pressed().length === 0)) {
    await budget.send(() => page.mouse.move(point.x, point.y));
  }
  const { extent } = await page.evaluateMainWorld<ReturnType<typeof scrollExtent>>(page.mainFrame, scrollExtent, [{ direction: action.direction, at: point, closedRootsKey: CLOSED_SHADOW_ROOTS_KEY }]);
  budget.check();
  await wheel(page, budget, extent, action, point);
}

async function wheel(page: CdpPage, budget: CallBudget, extent: number, action: { readonly direction: ScrollDirection; readonly distance: number }, point: ViewportPoint): Promise<void> {
  const { direction } = action;
  const distance = Math.max(1, Math.round(extent * action.distance));
  const [deltaX, deltaY] = scrollDelta(direction, distance);
  await budget.send(() => page.mouse.wheelAt(point.x, point.y, deltaX, deltaY));
  await page.evaluateMainWorld<void>(page.mainFrame, nextFrame).catch(() => undefined);
}

async function waitTouchFrame(page: CdpPage, budget: CallBudget, frameId: string): Promise<void> {
  if (page.hasOpenDialog() || page.isClosed()) return;
  const left = Math.max(1, budget.deadline.remaining() - RELEASE_MARGIN_MS);
  const frames = frameId === page.mainFrame ? [page.mainFrame] : [frameId, page.mainFrame];
  await withTimeout(waitFrames(page, frames), left, () => new Error('no frame in time')).catch(() => undefined);
}

async function touchGesture(
  page: CdpPage,
  budget: CallBudget,
  modifiers: readonly KeyModifier[],
  run: (touch: Touch) => Promise<void>,
  { frameId = page.mainFrame, waitFrame = true }: { readonly frameId?: string; readonly waitFrame?: boolean } = {},
): Promise<void> {
  const { signal } = budget.call;
  const cut = (): EngineError => new EngineError('OPERATION_TIMEOUT', 'the touch was cancelled before it ended: the step timed out', { retryable: false });
  const touch: Touch = async (at, held) => {
    const id = Symbol('touch');
    let down = false;
    let stopped = false;
    let lifting: Promise<void> | undefined;
    const lift = (cancel: boolean): Promise<void> => {
      if (lifting === undefined && down) {
        lifting = cancel
          ? page.touchscreen.cancel(id)
          : page.touchscreen.end(id).catch(async (cause: unknown) => {
              await page.touchscreen.cancel(id).catch(() => undefined);
              throw cause;
            });
      }

      return lifting ?? Promise.resolve();
    };
    const stop = (): void => {
      stopped = true;
      void lift(true).catch(() => undefined);
    };
    const going = (): void => {
      budget.check();
      if (stopped) throw cut();
    };
    const move = (to: ViewportPoint): Promise<void> => {
      going();
      return budget.send(() => page.touchscreen.move(to.x, to.y, id));
    };
    signal.addEventListener('abort', stop, { once: true });
    const left = budget.deadline.remaining();
    const timer = setTimeout(stop, Math.max(0, left - Math.min(RELEASE_MARGIN_MS, left / 4)));
    try {
      await budget.send(() => {
        down = true;
        return page.touchscreen.start(at.x, at.y, id);
      });
      going();
      await held?.(move);
      going();
      await lift(false);
    } catch (cause) {
      await lift(true).catch(() => undefined);
      throw cause;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  };
  await page.keyboard.withModifiers(modifiers, gesture(budget), () => run(touch), modifiers.length > 0);

  if (waitFrame) await waitTouchFrame(page, budget, frameId);
}

async function holdFinger(budget: CallBudget, ms: number): Promise<void> {
  const left = budget.deadline.remaining() - RELEASE_MARGIN_MS;
  await sleep(Math.max(0, Math.min(ms, left)), budget.call.signal);
  if (left <= 0 || ms > left) throw new EngineError('OPERATION_TIMEOUT', 'the touch was cancelled before it ended: the step timed out', { retryable: false });
}

async function touchTap(page: CdpPage, budget: CallBudget, at: ViewportPoint, count: number): Promise<void> {
  await touchGesture(page, budget, [], (touch) => page.afterAction(async () => {
    for (let sent = 0; sent < count; sent += 1) await touch(at);
  }, Math.max(1, budget.waits.remaining()), budget.call.signal));
}

async function touchTapNode(step: Step, count: number, modifiers: readonly KeyModifier[], skip?: () => Promise<boolean>): Promise<void> {
  const { page, budget } = step;
  await touchGesture(page, budget, modifiers, async (touch) => {
    const { point } = await actionableTarget(step, true);
    if (skip !== undefined && (await skip())) return;
    await page.afterAction(async () => {
      for (let sent = 0; sent < count; sent += 1) await touch(point);
    }, Math.max(1, budget.waits.remaining()), budget.call.signal);
  }, { frameId: step.frameId });
}

async function touchLongPress(page: CdpPage, budget: CallBudget, point: () => Promise<ViewportPoint>, durationMs = DEFAULT_LONG_PRESS_MS, frameId = page.mainFrame): Promise<void> {
  await touchGesture(page, budget, [], async (touch) => {
    const at = await point();
    await page.afterAction(() => touch(at, () => holdFinger(budget, durationMs)), Math.max(1, budget.waits.remaining()), budget.call.signal);
  }, { frameId });
}

async function touchLongPressNode(step: Step, durationMs: number | undefined): Promise<void> {
  await touchLongPress(step.page, step.budget, async () => (await actionableTarget(step, true)).point, durationMs, step.frameId);
}

async function touchDrag(
  page: CdpPage,
  budget: CallBudget,
  route: SwipePath,
  options: { readonly holdMs?: number; readonly durationMs?: number; readonly frameId?: string; readonly waitFrame?: boolean; readonly target?: () => Promise<ViewportPoint> },
): Promise<void> {
  const { from } = route;
  const { holdMs, durationMs, frameId, waitFrame, target } = options;
  const steps = durationMs === undefined ? TOUCH_STEPS : Math.max(2, Math.round(durationMs / FRAME_MS));
  await touchGesture(page, budget, [], (touch) => touch(from, async (move) => {
    if (holdMs !== undefined) await holdFinger(budget, holdMs);
    const to = target === undefined ? route.to : await target();
    const at = (index: number): ViewportPoint => whole({ x: from.x + ((to.x - from.x) * index) / steps, y: from.y + ((to.y - from.y) * index) / steps });
    if (durationMs === undefined) {
      const moves = Array.from({ length: steps - 1 }, (_, index) => at(index + 1));
      const last = moves.pop();
      await Promise.all(moves.map(move));
      await holdFinger(budget, TOUCH_REST_MS);
      if (last !== undefined) await move(last);
      await move(to);
      return;
    }
    const replies: Promise<void>[] = [];
    let failed: { readonly cause: unknown } | undefined;
    const startedAt = performance.now();
    for (let index = 1; index <= steps; index += 1) {
      await holdFinger(budget, Math.max(0, startedAt + (durationMs * index) / steps - performance.now()));
      if (failed !== undefined) throw failed.cause;
      const reply = move(at(index));
      reply.catch((cause: unknown) => {
        failed ??= { cause };
      });
      replies.push(reply);
    }
    await Promise.all(replies);
  }), { ...(frameId === undefined ? {} : { frameId }), ...(waitFrame === undefined ? {} : { waitFrame }) });
}

async function touchDragTo(step: Step, action: ActionOf<'dragTo'>): Promise<void> {
  const { page, registry } = step;
  const otherHome = registry.lookup(action.target);
  const from = await actionableTarget(step, true);
  const { found: to } = await dropTarget(step, otherHome, false);
  const again = await actionableTarget(step, true, { scroll: false });
  if (again.point.x !== from.point.x || again.point.y !== from.point.y) throw stale('the dragTo source moved while its target was waited on');
  await touchDrag(page, step.budget, { from: from.point, to: to.point }, {
    holdMs: DRAG_HOLD_MS,
    frameId: step.frameId,
    target: () => dropTarget(step, otherHome, false).then(({ found }) => found.point, (cause: unknown) => {
      if (page.isClosed()) return to.point;
      throw cause;
    }),
  });
}

async function zoomOf(page: CdpPage): Promise<number> {
  const { cssVisualViewport } = await page.session.send('Page.getLayoutMetrics');
  const zoom = cssVisualViewport.zoom;
  return zoom !== undefined && zoom > 0 ? zoom : 1;
}

function touchSwipePath(start: Box | ViewportPoint, scroll: number, direction: ScrollDirection, viewport: { readonly width: number; readonly height: number }, zoom: number): SwipePath | undefined {
  const travel = Math.max(1, Math.round(scroll)) + TOUCH_SLOP_PX / zoom;
  const [dx, dy] = scrollDelta(direction, -1);
  const inside = (value: number, edge: number, size: number): number => Math.min(edge + size - 1, Math.max(edge + 1, value));
  const from = 'width' in start
    ? whole({ x: inside(start.x + start.width / 2 - (dx * travel) / 2, start.x, start.width), y: inside(start.y + start.height / 2 - (dy * travel) / 2, start.y, start.height) })
    : start;
  const to = whole({ x: Math.min(viewport.width - 1, Math.max(1, from.x + dx * travel)), y: Math.min(viewport.height - 1, Math.max(1, from.y + dy * travel)) });
  return Math.hypot(to.x - from.x, to.y - from.y) < MIN_TOUCH_SWIPE_PX / zoom ? undefined : { from, to };
}

function touchSwipeDrags(
  planned: SwipePath,
  start: Box | ViewportPoint,
  total: number,
  drags: number,
  direction: ScrollDirection,
  viewport: { readonly width: number; readonly height: number },
  zoom: number,
): { readonly route: SwipePath; readonly drags: number } | undefined {
  const reach = Math.hypot(planned.to.x - planned.from.x, planned.to.y - planned.from.y) - TOUCH_SLOP_PX / zoom;
  if (reach >= Math.round(total / drags) - 1) return { route: planned, drags };
  if (reach < MIN_TOUCH_SWIPE_PX / zoom) return undefined;
  const more = Math.max(drags, Math.ceil(total / reach));
  const route = touchSwipePath(start, total / more, direction, viewport, zoom);
  return route === undefined ? undefined : { route, drags: more };
}

async function touchSwipePage(page: CdpPage, budget: CallBudget, action: SwipeAction, at?: ViewportPoint): Promise<void> {
  const [viewport, zoom] = await Promise.all([page.viewportSize(), zoomOf(page)]);
  const centre = at ?? whole({ x: viewport.width / 2, y: viewport.height / 2 });
  const drags = Math.ceil(action.distance / MAX_DRAG_SHARE);
  const slop = TOUCH_SLOP_PX / zoom;
  const measure = { direction: action.direction, at: centre, closedRootsKey: CLOSED_SHADOW_ROOTS_KEY };
  const touch = at === undefined ? { touch: { share: action.distance / drags, slop } } : {};
  const { extent, box, start, inFrame } = await page.evaluateMainWorld<ReturnType<typeof scrollExtent>>(page.mainFrame, scrollExtent, [{ ...measure, ...touch }]);
  budget.check();
  const total = extent * action.distance;
  const from = start ?? centre;
  const planned = touchSwipePath(from, total / drags, action.direction, viewport, zoom);
  const split = planned === undefined ? undefined : touchSwipeDrags(planned, from, total, drags, action.direction, viewport, zoom);
  if (split === undefined) throw notActionable(at === undefined ? 'there is not enough visible room in the viewport for a touch swipe' : 'there is not enough room from the starting point to pan in that direction');
  const next = async (): Promise<SwipePath | undefined> => {
    if (box === undefined && at !== undefined) return split.route;
    const again = box === undefined
      ? { ...(inFrame === true ? {} : { page: true }), touch: { share: action.distance / split.drags, slop } }
      : {};
    const now = await page.evaluateMainWorld<ReturnType<typeof scrollExtent>>(page.mainFrame, scrollExtent, [{ ...measure, ...again }]).catch((cause: unknown) => {
      if (isStaleProtocolError(cause)) return undefined;
      throw cause;
    });
    if (box !== undefined) return now?.box === undefined ? undefined : split.route;
    if (inFrame === true && now?.inFrame !== true) return undefined;
    return now?.start === undefined ? undefined : touchSwipePath(now.start, total / split.drags, action.direction, viewport, zoom);
  };
  await touchSwipe(page, budget, page.mainFrame, split.route, split.drags, action.durationMs, next);
}

async function touchSwipeNode(step: Step, action: ActionOf<'swipe'>): Promise<void> {
  const { page } = step;
  const vertical = action.direction === 'up' || action.direction === 'down';
  const zoom = await zoomOf(page);
  let reason: string | undefined;
  let split: { readonly route: SwipePath; readonly drags: number; readonly local: ViewportPoint } | undefined;
  let covered = false;
  let retries = 0;
  let frameRetries = 0;
  await pollCondition({
    deadline: step.deadline,
    signal: step.call.signal,
    negated: false,
    evaluate: async () => {
      split = undefined;
      const align = covered ? RETRY_ALIGNS[retries++ % RETRY_ALIGNS.length] : undefined;
      covered = false;
      const ready = await op(step, 'checkEnabled', false);
      if (!ready.ok) {
        if (ready.final === true) throw notActionable(`the element cannot take the swipe: ${ready.reason}`);
        reason = ready.reason;
        return false;
      }
      if ((await op(step, 'box')) === null) {
        reason = 'it has no box on screen to swipe';
        return false;
      }
      step.budget.check();
      if (align === undefined && frameRetries === 0) {
        const frame = page.frame(step.frameId);
        if (frame === undefined) throw stale('the frame the element is in went away');
        await withHandle(step, async (objectId) => {
          await frame.session.send('DOM.scrollIntoViewIfNeeded', { objectId });
        }).catch(async (cause: unknown) => {
          if (!(cause instanceof Error) || !/layout object/i.test(cause.message)) throw cause;
          await op(step, 'scrollIntoViewIfNeeded');
        });
      }
      const area = await beforeDeadline(step, align === undefined ? op(step, 'swipeArea') : op(step, 'swipeArea', align));
      if (area === ENDED) return false;
      if (!area.ok) {
        if (area.final === true) throw notActionable(`the element cannot take the swipe: ${area.reason}`);
        reason = area.reason;
        return false;
      }
      const { shown, box } = area;
      const corner = async (x: number, y: number): Promise<ViewportPoint> => (await toPage(page, step.frameId, { x, y })).point;
      const corners = await beforeDeadline(step, Promise.all([corner(shown.x, shown.y), corner(shown.x + shown.width, shown.y + shown.height)]));
      if (corners === ENDED) return false;
      const [topLeft, bottomRight] = corners;
      const scale = { x: (bottomRight.x - topLeft.x) / shown.width, y: (bottomRight.y - topLeft.y) / shown.height };
      if (Math.abs(scale.x) < 1e-6 || Math.abs(scale.y) < 1e-6) {
        reason = 'there is not enough visible room in the element for a touch swipe';
        return false;
      }
      const inPage = {
        x: Math.min(topLeft.x, bottomRight.x),
        y: Math.min(topLeft.y, bottomRight.y),
        width: Math.abs(bottomRight.x - topLeft.x),
        height: Math.abs(bottomRight.y - topLeft.y),
      };
      const viewport = await page.viewportSize();
      const drags = Math.ceil(action.distance / MAX_DRAG_SHARE);
      const total = (vertical ? box.height * Math.abs(scale.y) : box.width * Math.abs(scale.x)) * action.distance;
      const planned = touchSwipePath(inPage, total / drags, action.direction, viewport, zoom);
      const found = planned === undefined ? undefined : touchSwipeDrags(planned, inPage, total, drags, action.direction, viewport, zoom);
      if (found === undefined) {
        reason = 'there is not enough visible room in the element for a touch swipe';
        return false;
      }
      const { from } = found.route;
      const local = { x: shown.x + (from.x - topLeft.x) / scale.x, y: shown.y + (from.y - topLeft.y) / scale.y };
      const hit = await op(step, 'hitTest', local.x, local.y);
      if (!hit.ok) {
        covered = true;
        reason = `the swipe cannot start on it: ${hit.reason}`;
        return false;
      }
      const framed = await beforeDeadline(step, toPage(page, step.frameId, local));
      if (framed === ENDED) return false;
      if (framed.hit && step.frameId === page.mainFrame) {
        split = { ...found, local };
        return true;
      }
      if (framed.hit) {
        const frames = [...framed.ancestorFrameIds, step.frameId];
        const rested = await beforeDeadline(step, waitFrames(page, frames).then(() => toPage(page, step.frameId, local)));
        if (rested === ENDED) return false;
        const settled = framed.animated || rested.animated ? await beforeDeadline(step, waitFrames(page, frames).then(() => toPage(page, step.frameId, local))) : rested;
        if (settled === ENDED) return false;
        if ([rested, settled].some(({ point }) => Math.abs(point.x - from.x) > 0.5 || Math.abs(point.y - from.y) > 0.5)) {
          reason = 'the frame it is in is still moving';
          return false;
        }
        if (settled.hit) {
          split = { ...found, local };
          return true;
        }
      }
      const frameAlign = frameRetries === 0 ? 'center' : RETRY_ALIGNS[(frameRetries - 1) % RETRY_ALIGNS.length];
      frameRetries += 1;
      await beforeDeadline(step, toPage(page, step.frameId, local, frameAlign));
      reason = 'the frame it is in is hidden, or something covers the frame where the swipe would start';
      return false;
    },
    onTimeout: () => notActionable(`the element cannot take the swipe: ${reason ?? 'it never became actionable'}`),
  });
  if (split === undefined) throw notActionable(`the element cannot take the swipe: ${reason ?? 'it never became actionable'}`);
  const { route, local } = split;
  const next = async (): Promise<SwipePath | undefined> => {
    try {
      if ((await op(step, 'box')) === null) return undefined;
      if (!(await op(step, 'hitTest', local.x, local.y)).ok) return undefined;
      if (step.frameId === page.mainFrame) return route;
      const framed = await toPage(page, step.frameId, local);
      if (!framed.hit) return undefined;
      if (Math.abs(framed.point.x - route.from.x) > 0.5 || Math.abs(framed.point.y - route.from.y) > 0.5) return undefined;
      return route;
    } catch (cause) {
      if (isStaleProtocolError(cause)) return undefined;
      throw cause;
    }
  };
  await touchSwipe(page, step.budget, step.frameId, route, split.drags, action.durationMs, next);
}

async function touchSwipe(page: CdpPage, budget: CallBudget, frameId: string, route: SwipePath, drags: number, durationMs: number, next: () => Promise<SwipePath | undefined>): Promise<void> {
  const needed = drags * durationMs;
  const left = budget.deadline.remaining() - RELEASE_MARGIN_MS;
  if (needed >= left) {
    const short = new EngineError('OPERATION_TIMEOUT', `the swipe's drags take ${needed} ms, but only ${Math.max(0, Math.floor(left))} ms of its timeout remain`, { retryable: false });
    throw new EngineError('OPERATION_TIMEOUT', `${short.message}. Nothing was sent.`, { retryable: false, cause: short });
  }

  const loaderId = page.frame(frameId)?.loaderId;
  if (loaderId === undefined) throw stale('the frame the swipe is in went away');
  const sameDocument = (): boolean => page.frame(frameId)?.loaderId === loaderId;
  for (let drag = 0; drag < drags; drag += 1) {
    if (!sameDocument()) return;
    const dragPath = drag === 0 ? route : await next();
    if (!sameDocument()) return;
    if (dragPath === undefined) break;

    const remaining = budget.deadline.remaining() - RELEASE_MARGIN_MS;
    if (drag > 0 && durationMs >= remaining) {
      const short = `the next takes ${durationMs} ms, but only ${Math.max(0, Math.floor(remaining))} ms of its timeout remain`;
      throw new EngineError('ACTION_MAY_HAVE_COMMITTED', `the swipe sent ${drag} of its ${drags} drags, and ${short}. Raise the timeout.`, {
        retryable: false,
        cause: new EngineError('OPERATION_TIMEOUT', `the swipe's ${short}`, { retryable: false }),
      });
    }

    await touchDrag(page, budget, dragPath, { durationMs, waitFrame: false });
  }

  if (sameDocument()) await waitTouchFrame(page, budget, frameId);
}
