import { CallBudget, callAborted, ConfigurationError, EngineError, raceAbort, TestError, withTimeout, type EngineCall, type EngineScreenshotOptions, type ObservationPixels, type ScreenshotScale } from '@e2e-dev/core/engine';
import { CLOSED_SHADOW_ROOTS_KEY, placeMasks, removeMasks, SECURE_FIELD_SELECTOR, type MaskState } from '@e2e-dev/dom';
import type { Session } from './cdp/connection.ts';
import { translateCdpError } from './errors.ts';
import { newObjectGroup, paintsWithoutWorld, type CdpPage } from './page.ts';

const PIXEL_CAPTURE_TIMEOUT_MS = 10_000;

const FRAME_MASK_TIMEOUT_MS = 2_000;

const MAX_CLOSED_FIELDS = 64;

interface Viewport {
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
  readonly ratio: number;
}

type Disturbance = 'lost' | 'scrolled' | 'sized' | 'reflowed' | 'resized';

interface FrameMasks extends MaskState {
  readonly tracked?: boolean;
  readonly viewport?: Viewport;
  readonly disturbed?: Disturbance;
}

interface FrameLayers {
  readonly own: FrameMasks | undefined;
  readonly guard: FrameMasks | undefined;
}

const VIEWPORT_WATCH_KEY = 'e2e.captureViewportWatch';

const WATCH = `function (selector) {
  const key = Symbol.for(${JSON.stringify(VIEWPORT_WATCH_KEY)});
  globalThis[key]?.off();
  delete globalThis[key];
  const where = () => [innerWidth, innerHeight, scrollX, scrollY, visualViewport?.pageLeft, visualViewport?.pageTop].join();
  const fields = () => {
    const boxes = [];
    const visit = (root) => {
      for (const element of root.querySelectorAll(selector)) {
        const { x, y, width, height } = element.getBoundingClientRect();
        boxes.push([x, y, width, height].map(Math.round).join());
      }
      for (const element of root.querySelectorAll('*')) if (element.shadowRoot) visit(element.shadowRoot);
    };
    visit(document);
    return boxes.join(';');
  };
  const state = { fired: false, resized: false, reflowed: false, at: where(), where, fields, masked: undefined };
  const onePixel = () => innerWidth === 1 && innerHeight === 1;
  // A scroll made before placement can still dispatch its event under the capture: only one that finds the page elsewhere counts.
  const note = () => { if (!onePixel() && where() !== state.at) state.fired = true; };
  const targets = [window, window.visualViewport].filter((target) => target != null);
  const probe = document.createElement('div');
  let observer;
  state.off = () => {
    for (const target of targets) target.removeEventListener('scroll', note);
    observer?.disconnect();
    probe.remove();
  };
  globalThis[key] = state;
  for (const target of targets) target.addEventListener('scroll', note);
  probe.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; visibility: hidden !important; pointer-events: none !important;';
  document.documentElement.append(probe);
  const placed = probe.getBoundingClientRect();
  observer = new ResizeObserver(() => {
    const now = probe.getBoundingClientRect();
    if ((now.width === placed.width && now.height === placed.height) || onePixel()) return;
    state.resized = true;
    // Before the masks are in, nothing says where they will be.
    if (state.masked === undefined || fields() !== state.masked) state.reflowed = true;
  });
  observer.observe(probe);
  return true;
}`;

const PLACE = `function (selector) {
  const tracked = Symbol.for(${JSON.stringify(CLOSED_SHADOW_ROOTS_KEY)}) in globalThis;
  return { ...(${placeMasks.toString()})(selector), tracked };
}`;

const GUARD = `function (selector) {
  const masks = (${placeMasks.toString()})(selector);
  const watch = globalThis[Symbol.for(${JSON.stringify(VIEWPORT_WATCH_KEY)})];
  if (watch !== undefined) watch.masked = watch.fields();
  const viewport = { width: innerWidth, height: innerHeight, x: scrollX, y: scrollY, ratio: devicePixelRatio };
  return { ...masks, viewport };
}`;

const REMOVE = `function (selector) {
  return (${removeMasks.toString()})(selector);
}`;

const UNGUARD = `function (selector, watch) {
  const key = Symbol.for(${JSON.stringify(VIEWPORT_WATCH_KEY)});
  const state = globalThis[key];
  delete globalThis[key];
  let disturbed;
  if (watch) {
    if (typeof state?.off !== 'function' || typeof state.where !== 'function') disturbed = 'lost';
    else if (state.fired !== false) disturbed = 'scrolled';
    else if (state.where() !== state.at) disturbed = state.where().startsWith(state.at.split(',', 2).join() + ',') ? 'scrolled' : 'sized';
    else if (state.reflowed !== false) disturbed = 'reflowed';
    else if (state.resized !== false) disturbed = 'resized';
  }
  try { state?.off(); } catch {}
  return { ...(${removeMasks.toString()})(selector), ...(disturbed === undefined ? {} : { disturbed }) };
}`;

const REACHED = `function () {
  const closed = globalThis[Symbol.for(${JSON.stringify(CLOSED_SHADOW_ROOTS_KEY)})];
  for (let root = this.getRootNode(); root.nodeType === 11 && root.host != null; root = root.host.getRootNode()) {
    if (root.mode === 'closed' && closed?.get(root.host) !== root) return false;
  }
  return true;
}`;

const UNREACHED = 'a password field on the page is inside a closed shadow root no mask reaches (one declared in the page\'s markup), so the screenshot is withheld';
const UNCHECKED = 'a document on the page could not be read to check what its masks cover, so the screenshot is withheld';

interface ClosedField {
  readonly frameId: string;
  readonly backendNodeId: number;
}

async function closedFields(session: Session): Promise<ClosedField[]> {
  const { documents, strings } = await session.send('DOMSnapshot.captureSnapshot', { computedStyles: [] });
  const found: ClosedField[] = [];
  for (const document of documents) {
    const types = document.nodes.shadowRootType;
    if (types === undefined || types.index.length === 0) continue;
    const closed = new Set(types.index.filter((_, at) => strings[types.value[at]!] === 'closed'));
    if (closed.size === 0) continue;
    const { nodeName = [], attributes = [], parentIndex = [], backendNodeId = [] } = document.nodes;
    const rendered = new Set(document.layout.nodeIndex);
    const frameId = strings[document.frameId] ?? '';
    for (const [index, name] of nodeName.entries()) {
      if ((strings[name] ?? '').toLowerCase() !== 'input' || !rendered.has(index)) continue;
      const pairs = attributes[index] ?? [];
      let password = false;
      for (let at = 0; at + 1 < pairs.length; at += 2) {
        if ((strings[pairs[at]!] ?? '').toLowerCase() === 'type') password = (strings[pairs[at + 1]!] ?? '').toLowerCase() === 'password';
      }
      if (!password) continue;
      for (let at = index; at >= 0; at = parentIndex[at] ?? -1) {
        if (!closed.has(at)) continue;
        found.push({ frameId, backendNodeId: backendNodeId[index] ?? -1 });
        break;
      }
    }
  }
  return found;
}

async function unreachedFields(page: CdpPage, budget: CallBudget): Promise<string | undefined> {
  const bounded = <T>(work: Promise<T>): Promise<T> => withTimeout(raceAbort(work, budget.call.signal, 'screenshot masks'), Math.max(1, budget.deadline.remaining()), busy);
  let fields: ClosedField[];
  try {
    const live = page.allSessions().filter((session) => !page.sessionCrashed(session));
    fields = (await Promise.all(live.map((session) => bounded(closedFields(session))))).flat();
  } catch (cause) {
    if (page.isClosed() || endsCapture(cause)) throw cause;
    return UNCHECKED;
  }
  if (fields.length === 0) return undefined;
  if (fields.length > MAX_CLOSED_FIELDS) return UNREACHED;
  const reached = await Promise.all(fields.map(async ({ frameId, backendNodeId }) => {
    if (page.frame(frameId) === undefined) return false;
    const objectGroup = newObjectGroup();
    try {
      const objectId = await page.resolveBackendNode(frameId, backendNodeId, objectGroup);
      return (await page.callOn<boolean>(frameId, objectId, REACHED)) === true;
    } finally {
      page.releaseGroup(frameId, objectGroup);
    }
  }).map((check) => bounded(check).catch((cause: unknown) => {
    if (endsCapture(cause)) throw cause;
    return false;
  })));
  return reached.every(Boolean) ? undefined : UNREACHED;
}

interface Region {
  readonly fullPage: boolean;
  readonly clip?: EngineScreenshotOptions['clip'];
}

interface Shot {
  readonly image: Uint8Array<ArrayBuffer>;
  readonly logicalWidth: number;
  readonly ratio: number;
  readonly scroll?: { readonly x: number; readonly y: number };
}

type MaskedCapture = { readonly masked: number } & ((Shot & { readonly generation: number }) | { readonly withheld: string });

const turns = new WeakMap<CdpPage, Promise<unknown>>();

function inTurn<T>(page: CdpPage, budget: CallBudget, work: () => Promise<T>): Promise<T> {
  const turn = (turns.get(page) ?? Promise.resolve()).then(() => {
    budget.check();
    return work();
  });
  turns.set(page, turn.catch(() => undefined));
  return turn;
}

function busy(): EngineError {
  return new EngineError('OPERATION_TIMEOUT', 'the screenshot timed out: the page was too busy to place and check its masks in time', { retryable: false });
}

function endsCapture(cause: unknown): boolean {
  return cause instanceof EngineError && (cause.code === 'OPERATION_TIMEOUT' || cause.code === 'CANCELLED');
}

function inFrame<T>(page: CdpPage, frameId: string, world: 'main' | 'isolated', source: string, args: readonly unknown[], timeoutMs: number, signal?: AbortSignal): Promise<T | undefined> {
  const run = args.length === 0 ? `(${source})()` : source;
  const evaluated = world === 'main' ? page.evaluateMainWorld<T>(frameId, run, args) : page.evaluateIsolated<T>(frameId, run, args);
  const work = signal === undefined ? evaluated : raceAbort(evaluated, signal, 'screenshot masks');
  return withTimeout(work, Math.max(1, timeoutMs), busy).catch((cause: unknown) => {
    if (page.isClosed() || endsCapture(cause)) throw cause;
    return undefined;
  });
}

async function placeInFrame(page: CdpPage, frameId: string, selector: string, watch: boolean, budget: CallBudget): Promise<FrameLayers> {
  const step = <T>(world: 'main' | 'isolated', source: string, args: readonly unknown[]): Promise<T | undefined> => {
    if (budget.call.signal.aborted) return Promise.reject(callAborted(budget.call.signal, 'screenshot masks'));
    if (!budget.live()) return Promise.reject(busy());
    return inFrame<T>(page, frameId, world, source, args, budget.deadline.remaining(), budget.call.signal);
  };
  const watching = watch ? await step<boolean>('isolated', WATCH, [SECURE_FIELD_SELECTOR]) : true;
  const own = await step<FrameMasks>('main', PLACE, [selector]);
  const guard = await step<FrameMasks>('isolated', GUARD, [SECURE_FIELD_SELECTOR]);
  return { own, guard: watching === true ? guard : undefined };
}

async function removeFromFrame(page: CdpPage, frameId: string, selector: string, watch: boolean, budget: CallBudget): Promise<FrameLayers> {
  const { signal } = budget.call;
  const step = (world: 'main' | 'isolated', source: string, args: readonly unknown[]): Promise<FrameMasks | undefined> => {
    const work = inFrame<FrameMasks>(page, frameId, world, source, args, budget.live() ? Math.max(FRAME_MASK_TIMEOUT_MS, budget.deadline.remaining()) : FRAME_MASK_TIMEOUT_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort = (): void => undefined;
    const cut = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        timer = setTimeout(() => reject(busy()), FRAME_MASK_TIMEOUT_MS);
      };
      if (!signal.aborted) signal.addEventListener('abort', onAbort, { once: true });
    });
    return Promise.race([work, cut])
      .finally(() => {
        signal.removeEventListener('abort', onAbort);
        if (timer !== undefined) clearTimeout(timer);
      })
      .catch((cause: unknown) => {
        if (page.isClosed()) throw cause;
        return undefined;
      });
  };
  const guard = await step('isolated', UNGUARD, [SECURE_FIELD_SELECTOR, watch]);
  const own = await step('main', REMOVE, [selector]);
  return { own, guard };
}

function maskSelector(extra: readonly string[]): string {
  return [SECURE_FIELD_SELECTOR, ...extra].join(', ');
}

function placementFailure(placed: readonly FrameLayers[], main: FrameLayers | undefined): string | undefined {
  if (main?.guard?.viewport === undefined || main.own === undefined) return 'the main document could not be masked, so the screenshot is withheld';
  if (placed.some(({ own, guard }) => own === undefined || guard === undefined)) return 'a frame on the page could not be masked, so the screenshot is withheld';
  if (placed.some(({ own }) => own?.tracked !== true)) return 'a document on the page keeps no record of its closed shadow roots, so no mask is known to reach a secure field inside one, and the screenshot is withheld';
  if (placed.some(({ own, guard }) => own?.placed !== true || guard?.placed !== true)) return 'a mask did not cover the secure field it was placed over, so the screenshot is withheld';
  return undefined;
}

function watchFailure(placed: FrameLayers, saw: Disturbance | undefined): string | undefined {
  switch (saw) {
    case undefined:
      return undefined;
    case 'lost':
      return 'the watch on the viewport did not last through the screenshot, so nothing says the page held still under its masks, and the screenshot is withheld';
    case 'scrolled':
      return 'the page scrolled while the screenshot was taken, which moves a field out from under its mask, so the screenshot is withheld';
    case 'sized':
      return 'the viewport was left another size by the time the screenshot was taken, which can move a field out from under its mask, so the screenshot is withheld';
    case 'reflowed':
      return 'the viewport resized while the screenshot was taken and laid a secure field out away from its mask, so the screenshot is withheld';
    case 'resized':
      return (placed.own?.count ?? 0) > (placed.guard?.count ?? 0)
        ? 'the viewport resized while the screenshot was taken, which can move a masked element out from under its mask, so the screenshot is withheld'
        : undefined;
  }
}

function heldFailure(before: FrameMasks, now: FrameMasks | undefined): string | undefined {
  if (now === undefined) return 'a masked document could not be read after the screenshot, so it is withheld';
  if (!now.placed) return 'the masks did not last through the screenshot (the page loaded another document, or removed them), so the screenshot is withheld';
  if (now.count > before.count) return 'a secure field appeared while the screenshot was taken, after its masks were placed, so the screenshot is withheld';
  if (now.boxes !== before.boxes) return 'a secure field moved while the screenshot was taken, out from under its mask, so the screenshot is withheld';
  return undefined;
}

async function captureUnderMasks(page: CdpPage, region: Region, scale: 'css' | 'device', selector: string, budget: CallBudget): Promise<MaskedCapture> {
  const changes = page.frameChanges;
  const generation = page.generation;
  const all = page.frames().filter((frame) => !page.sessionCrashed(frame.session));
  if (all.some((frame) => page.setupFailed(frame.frameId) || paintsWithoutWorld(frame))) {
    return { masked: 0, withheld: 'a frame on the page could not be masked, so the screenshot is withheld' };
  }
  const frames = all.filter((frame) => frame.mainWorldId !== undefined).map((frame) => frame.frameId);
  const watch = region.fullPage;
  const placing = await Promise.allSettled(frames.map((frameId) => placeInFrame(page, frameId, selector, watch, budget)));
  const placed = placing.map((result): FrameLayers => (result.status === 'fulfilled' ? result.value : { own: undefined, guard: undefined }));
  const unplaced = placing.find((result) => result.status === 'rejected');
  const masked = placed.reduce((sum, { own, guard }) => sum + Math.max(own?.count ?? 0, guard?.count ?? 0), 0);
  const main = placed[frames.indexOf(page.mainFrame)];
  let refused = placementFailure(placed, main);
  let shot: Shot | undefined;
  let after: FrameLayers[] = [];
  let removeError: unknown;
  const shotAbort = new AbortController();
  try {
    if (unplaced !== undefined) throw unplaced.reason;
    refused ??= await unreachedFields(page, budget);
    if (refused === undefined) {
      budget.check();
      const taking = takeShot(page, region, scale, main!.guard!.viewport!, shotAbort.signal);
      taking.catch(() => undefined);
      const timeoutMs = Math.max(1, budget.deadline.remaining());
      shot = await withTimeout(raceAbort(taking, budget.call.signal, 'screenshot'), timeoutMs, () => new EngineError('OPERATION_TIMEOUT', `the screenshot timed out after ${timeoutMs}ms`, { retryable: false }));
      refused = await unreachedFields(page, budget);
    }
  } finally {
    shotAbort.abort();
    try {
      after = await Promise.all(frames.map((frameId) => removeFromFrame(page, frameId, selector, watch, budget)));
    } catch (cause) {
      removeError = cause;
    }
  }
  // oxlint-disable-next-line typescript/only-throw-error -- rethrow the original mask removal failure without overriding a capture failure
  if (removeError !== undefined) throw removeError;
  if (refused !== undefined || shot === undefined) return { masked, withheld: refused ?? 'the screenshot could not be taken' };
  if (page.frameChanges !== changes) return { masked, withheld: 'a frame attached, went away, or loaded another document while the screenshot was taken, so it is withheld' };
  for (let index = 0; index < frames.length; index += 1) {
    const before = placed[index]!;
    const now = after[index]!;
    const failed = heldFailure(before.guard!, now.guard) ?? watchFailure(before, now.guard?.disturbed) ?? heldFailure(before.own!, now.own);
    if (failed !== undefined) return { masked, withheld: failed };
  }
  return { masked, generation, ...shot };
}

function overlap(
  box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): { x: number; y: number; width: number; height: number } | undefined {
  const x = Math.max(box.x, bounds.x);
  const y = Math.max(box.y, bounds.y);
  const width = Math.min(box.x + box.width, bounds.x + bounds.width) - x;
  const height = Math.min(box.y + box.height, bounds.y + bounds.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

async function takeShot(page: CdpPage, region: Region, scale: 'css' | 'device', viewport: Viewport, signal: AbortSignal): Promise<Shot> {
  const { session } = page;
  const ratio = viewport.ratio > 0 ? viewport.ratio : 1;
  if (!region.fullPage) {
    const clip = scale === 'css' && ratio !== 1 ? { x: viewport.x, y: viewport.y, width: viewport.width, height: viewport.height, scale: 1 / ratio } : undefined;
    const { data } = await session.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, ...(clip === undefined ? {} : { clip }) });
    return { image: Buffer.from(data, 'base64'), logicalWidth: viewport.width, ratio };
  }
  const metrics = await session.send('Page.getLayoutMetrics');
  if (signal.aborted) throw new EngineError('OPERATION_TIMEOUT', 'the screenshot ended before capture started', { retryable: false });
  const zoom = metrics.cssVisualViewport.zoom ?? 1;
  const scrolled = { x: metrics.cssVisualViewport.pageX, y: metrics.cssVisualViewport.pageY };
  const content = metrics.cssContentSize;
  const whole = { x: 0, y: 0, width: Math.ceil(content.width), height: Math.ceil(content.height) };
  let kept = whole;
  if (region.clip !== undefined) {
    const inside = overlap(region.clip, whole);
    const { x, y, width, height } = region.clip;
    if (inside === undefined) throw new TestError('INVALID_ARGUMENT', `screenshot clip { x: ${x}, y: ${y}, width: ${width}, height: ${height} } is outside the page`);
    kept = inside;
  }
  const clip = { x: kept.x * zoom, y: kept.y * zoom, width: kept.width * zoom, height: kept.height * zoom, scale: scale === 'css' ? 1 / ratio : 1 };
  let data: string;
  try {
    ({ data } = await session.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true, clip, captureBeyondViewport: true }));
  } catch (cause) {
    await page.restoreTouchEmulation().catch(() => undefined);
    throw cause;
  }
  await page.restoreTouchEmulation();
  return { image: Buffer.from(data, 'base64'), logicalWidth: kept.width, ratio, scroll: scrolled };
}

export interface PixelCapture {
  readonly pixels: ObservationPixels;
  readonly maskedRegionCount: number;
  readonly maskingProven: boolean;
  readonly generation: number;
}

export function capturePixels(
  page: CdpPage,
  call: EngineCall,
  {
    fullPage = false,
    scale = 'css',
    deviceScaleFactor,
  }: { readonly fullPage?: boolean; readonly scale?: ScreenshotScale; readonly deviceScaleFactor?: number | undefined } = {},
): Promise<PixelCapture> {
  const budget = new CallBudget({ ...call, timeoutMs: Math.max(1, Math.min(call.timeoutMs, PIXEL_CAPTURE_TIMEOUT_MS)) }, 'observation screenshot', translateCdpError);
  return budget.run(async () => {
    const capture = await inTurn(page, budget, () => captureUnderMasks(page, { fullPage }, scale, SECURE_FIELD_SELECTOR, budget));
    if ('withheld' in capture) throw new ConfigurationError('POLICY_DENIED', capture.withheld);
    return {
      pixels: {
        data: capture.image,
        mediaType: 'image/png',
        ...(fullPage
          ? { scale: scale === 'device' ? (deviceScaleFactor ?? capture.ratio) : 1, scroll: capture.scroll ?? { x: 0, y: 0 } }
          : { logicalWidth: capture.logicalWidth }),
      },
      maskedRegionCount: capture.masked,
      maskingProven: true,
      generation: capture.generation,
    };
  });
}

export interface ScreenshotOptions extends EngineScreenshotOptions {
  readonly masks?: readonly string[];
}

export function captureScreenshot(page: CdpPage, options: ScreenshotOptions, call: EngineCall): Promise<Blob> {
  const budget = new CallBudget(call, 'screenshot', translateCdpError);
  return budget.run(async () => {
    const region: Region = { fullPage: options.fullPage === true || options.clip !== undefined, ...(options.clip === undefined ? {} : { clip: options.clip }) };
    const capture = await inTurn(page, budget, () => captureUnderMasks(page, region, 'device', maskSelector(options.masks ?? []), budget));
    if ('withheld' in capture) throw new ConfigurationError('POLICY_DENIED', capture.withheld);
    return new Blob([capture.image], { type: 'image/png' });
  });
}
