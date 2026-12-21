import type { Frame, Page } from 'playwright-core';
import {
  EngineError,
  sameSite,
  OBSERVED_NAME_LIMIT,
  OBSERVED_TEXT_LIMIT,
  type SemanticNode,
} from '@e2e-dev/core/engine';
import {
  assembleTree,
  decodeJsonTransfer,
  SECURE_FIELD_SELECTOR,
  transferDocumentMetadataFunction,
  type FrameChild,
} from '@e2e-dev/dom';
import { CaptureScope } from './capture-scope.ts';
import { checkReaderPage, readDocument } from './document-reader.ts';
import { ElementList } from './element-list.ts';
import { hasReadableDocument } from './frame-document.ts';
import { readFrame, scaledChild, withFrameBox, withoutBoxes } from './frame-transform.ts';
import type { ListedTarget } from './refs.ts';

export const ROOT_NODE_ID = 'root';

const MAX_FRAME_DEPTH = 4;

const DOCUMENT_CAPTURE_TIMEOUT_MS = 15_000;

const FRAME_CAPTURE_TIMEOUT_MS = 3_000;

export interface CaptureDeps {
  readonly testIdAttribute: string;
  readonly site: string | undefined;
  readonly base64Transfer: boolean;
  reserveIds(count: number): number;
  commit(id: string, target: ListedTarget): void;
}

export interface CaptureOptions {
  readonly framePath: readonly string[];
  readonly mainDocument?: string;
  readonly budget: number;
  readonly deadline: number;
  readonly signal: AbortSignal;
}

export interface CapturedDocument {
  readonly tree: SemanticNode;
  readonly nodeCount: number;
  readonly truncated: boolean;
  readonly location: string;
}

type StagedRef = readonly [id: string, target: ListedTarget];

class OffSiteDocument extends Error {}

export async function captureDocument(
  deps: CaptureDeps,
  host: Page | Frame,
  options: CaptureOptions,
): Promise<CapturedDocument> {
  const { framePath, signal } = options;
  const cap = framePath.length === 0 ? DOCUMENT_CAPTURE_TIMEOUT_MS : FRAME_CAPTURE_TIMEOUT_MS;
  const deadline = Math.min(options.deadline, Date.now() + cap);
  const scope = new CaptureScope(deadline, signal);
  const staged: StagedRef[] = [];
  const accepted = new Map<ElementList, boolean>();
  const stage = (id: string, target: ListedTarget): void => {
    let owned = accepted.get(target.list);
    if (owned === undefined) {
      owned = scope.own(target.list.handle);
      accepted.set(target.list, owned);
    }
    if (owned) staged.push([id, target]);
  };
  return scope.run(async () => {
    const captured = await captureInto(deps, scope, stage, host, options);
    scope.check();
    for (const [id, target] of staged) {
      deps.commit(id, target);
      scope.release(target.list.handle);
    }
    return captured;
  });
}

async function captureInto(
  deps: CaptureDeps,
  scope: CaptureScope,
  stage: (id: string, target: ListedTarget) => void,
  host: Page | Frame,
  { framePath, mainDocument, budget, signal }: CaptureOptions,
): Promise<CapturedDocument> {
  const captured = await scope.read(() => readDocument(scope, host, {
    testIdAttribute: deps.testIdAttribute,
    secureFieldSelector: SECURE_FIELD_SELECTOR,
    mode: {
      kind: 'tree' as const,
      maxNodes: budget,
      idSeed: deps.reserveIds(budget),
      nameLimit: OBSERVED_NAME_LIMIT,
      textLimit: OBSERVED_TEXT_LIMIT,
    },
  }), (handle) => scope.own(handle));
  const metadata = await scope.read(() => captured.evaluate(transferDocumentMetadataFunction, deps.base64Transfer));
  const { nodes, ids, truncated: walkTruncated, href } = decodeJsonTransfer(metadata);
  if (typeof href !== 'string') throw new EngineError('ENGINE_FAILURE', 'observation names no document', { retryable: false });
  const location = framePath.length === 0 ? observedLocation(href, host.url(), deps.site) : href;
  const main = mainDocument ?? documentOf(location);
  if (framePath.length > 0 && !(admitsFrame(href, deps.site, main) && isOnSiteFrame(host.url(), deps.site))) {
    throw new OffSiteDocument();
  }
  if (!Array.isArray(ids) || ids.length !== nodes.length) {
    throw new EngineError('ENGINE_FAILURE', 'observation ids do not align with its nodes', {
      retryable: false,
    });
  }
  if (framePath.length === 0 && ids.length > 0) ids[0] = ROOT_NODE_ID;
  const elementsHandle = await scope.read(() => captured.getProperty('elements'), (handle) => scope.own(handle));
  const list = new ElementList(elementsHandle);
  ids.forEach((id, index) => stage(id, { kind: 'listed', list, index }));
  let nodeCount = nodes.length;
  let truncated = walkTruncated === true;
  const frameChildren = new Map<number, FrameChild>();
  for (let index = 0; index < nodes.length; index += 1) {
    const raw = nodes[index]!;
    const selector = raw.frameSelector;
    if (selector === undefined) continue;
    const element = await scope.read(() => list.fetch(index), (handle) => scope.own(handle));
    const frame = await scope.read(() => element.contentFrame().catch(() => null));
    if (frame === null) continue;
    if (!isOnSiteFrame(frame.url(), deps.site)) continue;
    if (!(await scope.read(() => hasReadableDocument(frame, element)))) continue;
    if (framePath.length >= MAX_FRAME_DEPTH) {
      truncated = true;
      continue;
    }
    const remaining = budget - nodeCount;
    if (remaining <= 0 || Date.now() >= scope.deadline) {
      truncated = true;
      continue;
    }
    const geometry = await scope.read(() => element.evaluate(readFrame).catch((cause: unknown) => {
      checkReaderPage(frame.page(), cause);
      return undefined;
    }));
    if (geometry === undefined) {
      truncated = true;
      continue;
    }
    const child = await scope.read(() => captureDocument({ ...deps, commit: stage }, frame, {
      framePath: [...framePath, selector],
      mainDocument: main,
      budget: remaining,
      deadline: scope.deadline,
      signal,
    }).catch((cause: unknown) => {
      checkReaderPage(frame.page(), cause);
      return cause instanceof OffSiteDocument ? 'off-site' as const : undefined;
    }));
    if (child === 'off-site') continue;
    if (child === undefined) {
      truncated = true;
      continue;
    }
    nodes[index] = withFrameBox(raw, geometry.box);
    const { inset, scale } = geometry;
    frameChildren.set(index, scale === null ? { tree: withoutBoxes(child.tree), inset } : scaledChild({ tree: child.tree, inset }, scale));
    nodeCount += child.nodeCount;
    truncated ||= child.truncated;
  }
  if (nodes.length === 0 || ids.length === 0) {
    throw new EngineError('NODE_STALE', 'observation produced no nodes', { retryable: true });
  }
  return { tree: assembleTree(nodes, ids, framePath, frameChildren), nodeCount, truncated, location };
}

function observedLocation(href: string, shown: string, site: string | undefined): string {
  if (site !== undefined || !href.startsWith('file:') || documentOf(href) === documentOf(shown)) return shown;
  if (shown.startsWith('file:')) throw new EngineError('NODE_STALE', 'the page moved to another file while it was read', { retryable: true });
  return href;
}

function admitsFrame(url: string, site: string | undefined, mainDocument: string): boolean {
  return isOnSiteFrame(url, site) || documentOf(url) === mainDocument;
}

function documentOf(url: string): string {
  const end = url.search(url.startsWith('file:') ? /[?#]/ : /#/);
  return end === -1 ? url : url.slice(0, end);
}

export function isOnSiteFrame(url: string, site: string | undefined): boolean {
  if (url === '' || url === 'about:blank' || url === 'about:srcdoc') return true;
  if (site === undefined) return false;
  const protocol = URL.canParse(url) ? new URL(url).protocol : undefined;
  return protocol !== 'data:' && sameSite(url, site);
}
