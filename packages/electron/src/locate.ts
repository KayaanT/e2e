import {
  EngineError,
  OBSERVED_NAME_LIMIT,
  OBSERVED_TEXT_LIMIT,
  resolveExpression,
  TestError,
  type CustomLocatorExpression,
  type EngineSnapshot,
  type LocatorExpression,
  type SemanticNode,
} from '@e2e-dev/core/engine';
import { assembleTree, SECURE_FIELD_SELECTOR, type AllCandidateFilter } from '@e2e-dev/dom';
import type { DevTools, PageNodes, PageRead, PageReadOptions } from './devtools.ts';
import { stale } from './errors.ts';
import type { PageTarget } from './page.ts';
import { nodeId, ROOT_ID, type AppWindow } from './windows.ts';

const MAX_OBSERVED_NODES = 3_000;
const MAX_LOCATE_NODES = 50_000;

export interface WindowRead {
  readonly window: AppWindow;
  readonly generation: number;
  readonly root: SemanticNode;
  readonly truncated: boolean;
  readonly url: string;
  readonly viewport: { readonly width: number; readonly height: number };
}

interface LocateRead extends WindowRead {
  readonly selected: ReadonlyMap<string, ReadonlySet<string>>;
  readonly ariaHidden: ReadonlySet<string>;
  readonly mixed: ReadonlySet<string>;
  readonly labels: ReadonlyMap<string, readonly string[]>;
  readonly ariaReads: ReadonlyMap<string, { readonly role: string | null; readonly name: string | null; readonly level: number | null }>;
  readonly screen?: WindowRead;
}

export interface ReadContext {
  readonly testIdAttribute: string;
}

const SELECTOR_TYPE = 'selector';

export function selectorExpression(selector: string): CustomLocatorExpression {
  return { kind: 'custom', type: SELECTOR_TYPE, value: selector };
}

function expressionSelectors(expression: LocatorExpression, found = new Set<string>()): readonly string[] {
  switch (expression.kind) {
    case 'query':
      if (expression.scope !== undefined) expressionSelectors(expression.scope, found);
      break;
    case 'filter':
      for (const inner of [expression.source, expression.has, expression.hasNot]) if (inner !== undefined) expressionSelectors(inner, found);
      break;
    case 'index':
      expressionSelectors(expression.source, found);
      break;
    case 'union':
      expressionSelectors(expression.left, found);
      expressionSelectors(expression.right, found);
      break;
    case 'custom':
      if (expression.type === SELECTOR_TYPE && typeof expression.value === 'string') found.add(expression.value);
      for (const inner of [expression.source, expression.scope]) if (inner !== undefined) expressionSelectors(inner, found);
      break;
  }
  return [...found];
}

export type ReadMode = 'tree' | 'all';

export async function readWindow(devtools: DevTools, window: AppWindow, mode: ReadMode, context: ReadContext): Promise<WindowRead> {
  if (mode === 'all') return await readAll(devtools, window, context, undefined, false);
  const { page } = window;
  const { generation } = page;
  const answer = await inDocument(window, generation, () => devtools.read(page, { ...readOptions(context), mode: treeMode(page) }, []));
  return built(window, generation, answer, answer, true);
}

function filterFor(expression: LocatorExpression | undefined): AllCandidateFilter | undefined {
  if (expression === undefined) return undefined;
  if (expression.kind === 'index') return filterFor(expression.source);
  if (expression.kind === 'custom' && expression.type === SELECTOR_TYPE && expression.source === undefined && expression.scope === undefined) return { kind: 'keep' };
  if (expression.kind !== 'query' || expression.scope !== undefined) return undefined;
  const { query } = expression;
  switch (query.kind) {
    case 'testId':
    case 'label':
    case 'placeholder':
      return { kind: query.kind };
    case 'role':
      return query.value.kind === 'string' && query.value.value !== '' ? { kind: 'role', role: query.value.value } : undefined;
    default:
      return undefined;
  }
}

async function readAll(devtools: DevTools, window: AppWindow, context: ReadContext, expression: LocatorExpression | undefined, withScreen: boolean): Promise<LocateRead> {
  const filter = filterFor(expression);
  const { page } = window;
  const { generation } = page;
  const answer = await inDocument(window, generation, () =>
    devtools.read(
      page,
      {
        ...readOptions(context),
        mode: { kind: 'all', maxNodes: MAX_LOCATE_NODES, idSeed: page.reserveIds(MAX_LOCATE_NODES), ...(filter === undefined ? {} : { filter, countSkipped: true }) },
        ...(withScreen ? { screen: treeMode(page) } : {}),
      },
      expression === undefined ? [] : expressionSelectors(expression),
    ),
  );
  const invalid = Object.entries(answer.invalid)[0];
  if (invalid !== undefined) throw new TestError('INVALID_LOCATOR', `${JSON.stringify(invalid[0])} is not a CSS selector: ${invalid[1]}`);
  const read = built(window, generation, answer, answer, false);
  const idOf = (id: string): string => nodeId(window, generation, id);
  const labels = new Map<string, readonly string[]>();
  const ariaReads = new Map<string, { readonly role: string | null; readonly name: string | null; readonly level: number | null }>();
  for (const [index, id] of answer.ids.entries()) {
    const found = answer.nodes[index]?.labels;
    if (found !== null && found !== undefined) labels.set(idOf(id), found);
    const aria = answer.nodes[index]?.ariaRead;
    if (aria !== undefined) ariaReads.set(idOf(id), aria);
  }

  return {
    ...read,
    selected: new Map(Object.entries(answer.selected).map(([selector, ids]) => [selector, new Set(ids.map(idOf))])),
    ariaHidden: new Set(answer.ids.filter((_, index) => answer.nodes[index]?.ariaHidden === true).map(idOf)),
    mixed: new Set(answer.ids.filter((_, index) => answer.nodes[index]?.mixed === true).map(idOf)),
    labels,
    ariaReads,
    ...(answer.screen === undefined ? {} : { screen: built(window, generation, answer, answer.screen, true) }),
  };
}

function readOptions(context: ReadContext): Pick<PageReadOptions, 'testIdAttribute' | 'secureFieldSelector'> {
  return { testIdAttribute: context.testIdAttribute, secureFieldSelector: SECURE_FIELD_SELECTOR };
}

function treeMode(page: PageTarget): NonNullable<PageReadOptions['screen']> {
  return { kind: 'tree', maxNodes: MAX_OBSERVED_NODES, idSeed: page.reserveIds(MAX_OBSERVED_NODES), nameLimit: OBSERVED_NAME_LIMIT, textLimit: OBSERVED_TEXT_LIMIT };
}

function built(window: AppWindow, generation: number, answer: PageRead, part: PageNodes, observation: boolean): WindowRead {
  const { nodes, ids } = part;
  if (!Array.isArray(ids) || ids.length !== nodes.length || nodes.length === 0) throw stale('the window has no document yet');
  const tree = assembleTree(
    nodes,
    ids.map((id, index) => (observation && index === 0 ? ROOT_ID : nodeId(window, generation, id))),
    [],
    new Map(),
  );
  return {
    window,
    generation,
    root: observation && answer.title !== '' ? { ...tree, name: answer.title.slice(0, OBSERVED_NAME_LIMIT) } : tree,
    truncated: part.truncated,
    url: window.page.url(),
    viewport: answer.viewport,
  };
}

export async function inDocument<T>(window: AppWindow, generation: number, read: () => Promise<T>): Promise<T> {
  const moved = (): boolean => window.page.generation !== generation;
  let result: T;
  try {
    result = await read();
  } catch (cause) {
    if (moved()) throw stale('the window loaded another document while it was read', cause);
    throw cause;
  }
  if (moved()) throw stale('the window loaded another document while it was read');
  return result;
}

export function snapshotOf(read: WindowRead, open: readonly AppWindow[]): EngineSnapshot {
  const active = open.indexOf(read.window);
  return {
    location: read.url,
    root: read.root,
    viewport: read.viewport,
    ...(read.truncated ? { truncated: true } : {}),
    ...(open.length >= 2 && active >= 0 ? { screens: { count: open.length, active } } : {}),
  };
}

export async function locateIn(
  devtools: DevTools,
  window: AppWindow,
  expression: LocatorExpression,
  context: ReadContext,
  withScreen = false,
): Promise<{ readonly nodes: readonly SemanticNode[]; readonly screen: WindowRead | undefined }> {
  const read = await readAll(devtools, window, context, expression, withScreen);
  const hasRoleQuery = (part: LocatorExpression): boolean => {
    switch (part.kind) {
      case 'query':
        return part.query.kind === 'role' || (part.scope !== undefined && hasRoleQuery(part.scope));
      case 'filter':
        return hasRoleQuery(part.source) || (part.has !== undefined && hasRoleQuery(part.has)) || (part.hasNot !== undefined && hasRoleQuery(part.hasNot));
      case 'index':
        return hasRoleQuery(part.source);
      case 'union':
        return hasRoleQuery(part.left) || hasRoleQuery(part.right);
      case 'custom':
        return (part.source !== undefined && hasRoleQuery(part.source)) || (part.scope !== undefined && hasRoleQuery(part.scope));
    }
  };
  const applyAria = read.ariaReads.size > 0 && hasRoleQuery(expression);
  const ROLE_MARK = '\u0000role';
  const roleMarks = new Map<string, Set<string>>();
  const markOf = (ids: Set<string>): CustomLocatorExpression => {
    const key = String(roleMarks.size);
    roleMarks.set(key, ids);
    return { kind: 'custom', type: ROLE_MARK, value: key };
  };
  const resolveOptions = {
    textQuery: 'text' as const,
    roleHidden: (node: SemanticNode) => read.ariaHidden.has(node.ref.id),
    mixed: (node: SemanticNode) => read.mixed.has(node.ref.id),
    labels: (node: SemanticNode) => read.labels.get(node.ref.id),
    custom: (node: CustomLocatorExpression, candidates: readonly SemanticNode[]) => {
      if (node.type === ROLE_MARK && typeof node.value === 'string') {
        const marked = roleMarks.get(node.value);
        return marked === undefined ? [] : candidates.filter((candidate) => marked.has(candidate.ref.id));
      }
      if (node.type !== SELECTOR_TYPE || typeof node.value !== 'string') {
        throw new EngineError('UNSUPPORTED_CAPABILITY', `an electron() target resolves no custom locator of type ${JSON.stringify(node.type)}`, { retryable: false });
      }
      const matched = read.selected.get(node.value);
      return matched === undefined ? [] : candidates.filter((candidate) => matched.has(candidate.ref.id));
    },
  };
  let resolvedExpression = expression;
  if (applyAria) {
    const roleById = new Map<string, SemanticNode>();
    const adjust = (node: SemanticNode): SemanticNode => {
      const aria = read.ariaReads.get(node.ref.id);
      const children = node.children?.map(adjust);
      let adjusted: SemanticNode;
      if (aria !== undefined) {
        const { role: _oldRole, name: _oldName, level: _oldLevel, ...rest } = node;
        adjusted = {
          ...rest,
          ...(aria.role === null ? {} : { role: aria.role }),
          ...(aria.name === null ? {} : { name: aria.name }),
          ...(aria.level === null ? {} : { level: aria.level }),
          ...(children === undefined ? {} : { children }),
        };
      } else {
        adjusted = children === undefined ? node : { ...node, children };
      }
      roleById.set(adjusted.ref.id, adjusted);
      return adjusted;
    };
    adjust(read.root);
    const rewriteRoles = (part: LocatorExpression, roots: readonly SemanticNode[]): LocatorExpression => {
      switch (part.kind) {
        case 'query': {
          if (part.query.kind !== 'role') {
            return part.scope === undefined ? part : { ...part, scope: rewriteRoles(part.scope, roots) };
          }
          if (part.scope === undefined) {
            const roleRoots = roots.map((root) => roleById.get(root.ref.id) ?? root);
            const matched = resolveExpression(part, roleRoots, resolveOptions);
            return markOf(new Set(matched.map((node) => node.ref.id)));
          }
          const scopes = resolveExpression(rewriteRoles(part.scope, roots), roots, resolveOptions);
          const ids = new Set<string>();
          for (const scope of scopes) {
            const roleScope = roleById.get(scope.ref.id) ?? scope;
            for (const match of resolveExpression({ kind: 'query', query: part.query }, roleScope.children ?? [], resolveOptions)) ids.add(match.ref.id);
          }
          return markOf(ids);
        }
        case 'filter': {
          const source = rewriteRoles(part.source, roots);
          const hasRole = part.has !== undefined && hasRoleQuery(part.has);
          const hasNotRole = part.hasNot !== undefined && hasRoleQuery(part.hasNot);
          if (!hasRole && !hasNotRole) return { ...part, source };
          const textFiltered: LocatorExpression = part.hasText === undefined && part.hasNotText === undefined
            ? source
            : {
                kind: 'filter',
                source,
                ...(part.hasText === undefined ? {} : { hasText: part.hasText }),
                ...(part.hasNotText === undefined ? {} : { hasNotText: part.hasNotText }),
              };
          const candidates = resolveExpression(textFiltered, roots, resolveOptions);
          const ids = new Set<string>();
          for (const candidate of candidates) {
            const children = candidate.children ?? [];
            if (part.has !== undefined && resolveExpression(rewriteRoles(part.has, children), children, resolveOptions).length === 0) continue;
            if (part.hasNot !== undefined && resolveExpression(rewriteRoles(part.hasNot, children), children, resolveOptions).length > 0) continue;
            ids.add(candidate.ref.id);
          }
          return markOf(ids);
        }
        case 'index':
          return { ...part, source: rewriteRoles(part.source, roots) };
        case 'union':
          return { ...part, left: rewriteRoles(part.left, roots), right: rewriteRoles(part.right, roots) };
        case 'custom':
          return {
            ...part,
            ...(part.source === undefined ? {} : { source: rewriteRoles(part.source, roots) }),
            ...(part.scope === undefined ? {} : { scope: rewriteRoles(part.scope, roots) }),
          };
      }
    };
    resolvedExpression = rewriteRoles(expression, [read.root]);
  }
  const nodes = resolveExpression(resolvedExpression, [read.root], resolveOptions);
  if (read.truncated) throw stale(`the window was read only in part (more than ${MAX_LOCATE_NODES} elements), so its matches may not be all of them`);
  return { nodes, screen: read.screen };
}
