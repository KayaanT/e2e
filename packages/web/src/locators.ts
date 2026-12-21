import type { FrameLocator, Locator as PwLocator, Page } from 'playwright-core';
import { EngineError, TestError, type CustomLocatorExpression, type LocatorExpression, type SemanticQuery, type TextPattern } from '@e2e-dev/core/engine';
import { SEARCH_ROOTS_SELECTOR_ENGINE } from './closed-shadow.ts';
import { exactLabelSelector } from './label-selector.ts';
import { SECURE_FIELD_SELECTOR } from '@e2e-dev/dom';
import { SHOWN_SELECTOR } from './shown-selector.ts';

type PwScope = Page | FrameLocator | PwLocator;

export function selectorNode(selector: string, scope?: LocatorExpression): CustomLocatorExpression {
  return scope === undefined ? { kind: 'custom', type: 'selector', value: selector } : { kind: 'custom', type: 'selector', value: selector, scope };
}

export function frameNode(selector: string, source: LocatorExpression): CustomLocatorExpression {
  return { kind: 'custom', type: 'frame', value: selector, source };
}

function webNode(expression: CustomLocatorExpression):
  | { readonly type: 'selector'; readonly selector: string; readonly scope: LocatorExpression | undefined }
  | { readonly type: 'frame'; readonly selector: string; readonly source: LocatorExpression } {
  const { type, value } = expression;
  if (type !== 'selector' && type !== 'frame') {
    throw new EngineError('UNSUPPORTED_CAPABILITY', `the web engine has no locator node of type ${JSON.stringify(type)}`, { retryable: false });
  }
  if (typeof value !== 'string' || value === '') throw new TestError('INVALID_LOCATOR', `a ${type} locator node takes a nonempty selector string`);
  if (type === 'selector') {
    if (expression.source !== undefined) throw new TestError('INVALID_LOCATOR', 'a selector locator node wraps no source expression');
    return { type, selector: value, scope: expression.scope };
  }
  if (expression.source === undefined) throw new TestError('INVALID_LOCATOR', 'a frame locator node needs the source expression it resolves inside the frame');
  if (expression.scope !== undefined) {
    throw new EngineError('UNSUPPORTED_CAPABILITY', 'a frame locator node runs from the page, never within a scope', { retryable: false });
  }
  return { type, selector: value, source: expression.source };
}

function patternToPw(pattern: TextPattern): string | RegExp {
  if (pattern.kind === 'regexp') return selectorSafeRegExp(new RegExp(pattern.source, pattern.flags));
  return pattern.value;
}

function selectorSafeRegExp(re: RegExp): RegExp {
  if (!/[uv]/.test(re.flags)) return re;
  const source = re.source
    .replace(/["'`]/g, (quote) => `\\x${quote.charCodeAt(0).toString(16)}`)
    .replace(/>>/g, '>\\x3e');
  return source === re.source ? re : new RegExp(source, re.flags);
}

function patternExact(pattern: TextPattern): boolean {
  return pattern.kind === 'string' ? pattern.exact : false;
}

function testIdSelector(attribute: string, pattern: TextPattern): string {
  const name = attribute.includes(',') ? JSON.stringify(attribute) : attribute;
  const value =
    pattern.kind === 'regexp'
      ? escapeRegexForSelector(selectorSafeRegExp(new RegExp(pattern.source, pattern.flags)))
      : `"${pattern.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"s`;
  return `internal:testid=[${name}=${value}]`;
}

function escapeRegexForSelector(re: RegExp): string {
  if (/[uv]/.test(re.flags)) return String(re);
  return String(re)
    .replace(/(^|[^\\])(\\\\)*(["'`])/g, '$1$2\\$3')
    .replace(/>>/g, '\\>\\>');
}

const ARIA_ROLE_BY_CONTRACT_ROLE: Readonly<Record<string, string>> = { image: 'img' };

const VALUED_SELECTOR = 'input:not([type="checkbox" i]):not([type="radio" i]), textarea, select';

type Candidates =
  | { readonly kind: 'playwright'; readonly locate: (roots: PwLocator) => PwLocator }
  | { readonly kind: 'css'; readonly selector: string }
  | { readonly kind: 'engine'; readonly selector: string };

const GLYPH_OR_SPACE = '[\\s\\p{Co}]';

function glyphTolerantName(name: string, exact: boolean): RegExp {
  return tolerantPattern(name.replace(/[\u200b\u00ad]/g, ''), exact, GLYPH_OR_SPACE);
}

function whitespaceTolerantText(text: string, exact: boolean): RegExp {
  return tolerantPattern(text, exact, '\\s');
}

function tolerantPattern(text: string, exact: boolean, gap: string): RegExp {
  const body = escapedWords(text).join(`${gap}+`);
  if (!exact) return selectorSafeRegExp(new RegExp(body, 'iu'));
  const anchored = body === '' ? `^${gap}*$` : `^${gap}*${body}${gap}*$`;
  return selectorSafeRegExp(new RegExp(anchored, 'u'));
}

function escapedWords(text: string): string[] {
  return text
    .trim()
    .split(/\s+/u)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
}

function candidatesOf(query: SemanticQuery, testIdAttribute: string): Candidates {
  switch (query.kind) {
    case 'role': {
      if (query.value.kind !== 'string') {
        throw new EngineError('ENGINE_FAILURE', 'role query value must be a string', {
          retryable: false,
        });
      }
      const options: Parameters<Page['getByRole']>[1] = {};
      const states = query.states ?? {};
      if (states.checked !== undefined) options.checked = states.checked;
      if (states.disabled !== undefined) options.disabled = states.disabled;
      if (states.selected !== undefined) options.selected = states.selected;
      if (states.expanded !== undefined) options.expanded = states.expanded;
      if (states.pressed !== undefined) options.pressed = states.pressed;
      if (query.level !== undefined) options.level = query.level;
      const role = (ARIA_ROLE_BY_CONTRACT_ROLE[query.value.value] ?? query.value.value) as Parameters<Page['getByRole']>[0];
      const name = query.name;
      if (name === undefined) return { kind: 'playwright', locate: (roots) => roots.getByRole(role, options) };
      if (name.kind === 'regexp') return { kind: 'playwright', locate: (roots) => roots.getByRole(role, { ...options, name: patternToPw(name) }) };
      return { kind: 'playwright', locate: (roots) => roots.getByRole(role, { ...options, name: glyphTolerantName(name.value, name.exact) }) };
    }
    case 'label':
      return query.value.kind === 'string' && query.value.exact
        ? {
            kind: 'engine',
            selector: exactLabelSelector({ value: query.value.value, testIdAttribute, secureFieldSelector: SECURE_FIELD_SELECTOR }),
          }
        : { kind: 'playwright', locate: (roots) => roots.getByLabel(patternToPw(query.value), { exact: false }) };
    case 'placeholder': {
      const value = query.value;
      const pattern = value.kind === 'string' ? whitespaceTolerantText(value.value, value.exact) : patternToPw(value);
      return { kind: 'playwright', locate: (roots) => roots.getByPlaceholder(pattern) };
    }
    case 'text':
      return { kind: 'playwright', locate: (roots) => roots.getByText(patternToPw(query.value), { exact: patternExact(query.value) }) };
    case 'displayValue':
      return { kind: 'css', selector: VALUED_SELECTOR };
    case 'testId':
      return { kind: 'playwright', locate: (roots) => roots.locator(testIdSelector(testIdAttribute, query.value)) };
  }
}

function queryToPw(scope: PwScope, query: SemanticQuery, testIdAttribute: string): PwLocator {
  const candidates = candidatesOf(query, testIdAttribute);
  switch (candidates.kind) {
    case 'css':
      return scope.locator(`${SEARCH_ROOTS_SELECTOR_ENGINE}=${candidates.selector}`);
    case 'engine':
      return scope.locator(candidates.selector);
    case 'playwright':
      return candidates.locate(scope.locator(`${SEARCH_ROOTS_SELECTOR_ENGINE}=`));
  }
}

export type PositionalStep = 'first' | 'last' | number;

type PwFilterOptions = NonNullable<Parameters<PwLocator['filter']>[0]>;

export type PostStep =
  | { readonly kind: 'index'; readonly index: PositionalStep }
  | { readonly kind: 'filter'; readonly options: PwFilterOptions };

function visibleQueryToPw(scope: PwScope, query: SemanticQuery, options: ProjectionOptions): PwLocator {
  return narrowedToVisible(queryToPw(scope, query, options.testIdAttribute), query, options.frameHidden);
}

const NOTHING_SELECTOR = 'css=:not(*)';

function narrowedToVisible(located: PwLocator, query: SemanticQuery, frameHidden: boolean): PwLocator {
  if (frameHidden && (query.visible === true || query.kind === 'role')) return located.locator(NOTHING_SELECTOR);
  if (query.visible !== true) return located;
  return located.locator(SHOWN_SELECTOR);
}

export interface ProjectionOptions {
  readonly testIdAttribute: string;
  readonly frameHidden: boolean;
}

export interface ProjectedLocator {
  readonly locator: PwLocator;
  readonly displayValue: TextPattern | null;
  readonly name: TextPattern | null;
  readonly composable: PwLocator | null;
  readonly steps: readonly PostStep[];
  readonly visible: boolean;
}

function positioned(locator: PwLocator, index: 'first' | 'last' | number): PwLocator {
  if (index === 'first') return locator.first();
  if (index === 'last') return locator.last();
  return locator.nth(index);
}

function plain(locator: PwLocator): ProjectedLocator {
  return { locator, displayValue: null, name: null, composable: null, steps: [], visible: false };
}

const DISPLAY_VALUE_COMPOSITION_MESSAGE =
  'displayValue queries cannot scope child queries or serve as a has or hasNot filter in this engine';

function project(scope: PwScope, expression: LocatorExpression, options: ProjectionOptions): ProjectedLocator {
  switch (expression.kind) {
    case 'union': {
      const left = requireComposable(project(scope, expression.left, options));
      const right = requireComposable(project(scope, expression.right, options));
      return plain(left.or(right));
    }
    case 'query': {
      const inner =
        expression.scope === undefined
          ? scope
          : requireComposable(project(scope, expression.scope, options));
      const { query } = expression;
      const exactLabel = query.kind === 'label' && query.value.kind === 'string' && query.value.exact ? query.value : null;
      const locator = visibleQueryToPw(inner, query, options);
      return {
        locator,
        displayValue: query.kind === 'displayValue' ? query.value : null,
        name: exactLabel,
        composable: exactLabel === null ? null : locator,
        steps: [],
        visible: query.visible === true,
      };
    }
    case 'filter': {
      const source = project(scope, expression.source, options);
      const filter: PwFilterOptions = {};
      if (expression.hasText !== undefined) filter.hasText = patternToPw(expression.hasText);
      if (expression.hasNotText !== undefined) filter.hasNotText = patternToPw(expression.hasNotText);
      if (expression.has !== undefined) {
        filter.has = requireComposable(project(scope, expression.has, options));
      }
      if (expression.hasNot !== undefined) {
        filter.hasNot = requireComposable(project(scope, expression.hasNot, options));
      }
      if (source.steps.length > 0) {
        return {
          ...source,
          composable: source.composable === null ? null : source.composable.filter(filter),
          steps: [...source.steps, { kind: 'filter', options: filter }],
        };
      }
      return {
        ...source,
        locator: source.locator.filter(filter),
        composable: source.composable === null ? null : source.composable.filter(filter),
        steps: [],
      };
    }
    case 'index': {
      const source = project(scope, expression.source, options);
      if (source.displayValue !== null || source.name !== null) {
        return {
          ...source,
          composable: source.composable === null ? null : positioned(source.composable, expression.index),
          steps: [...source.steps, { kind: 'index', index: expression.index }],
        };
      }
      return plain(positioned(source.locator, expression.index));
    }
    case 'custom': {
      const node = webNode(expression);
      if (node.type === 'frame') return project(scope.frameLocator(node.selector), node.source, options);
      const inner = node.scope === undefined ? scope : requireComposable(project(scope, node.scope, options));
      return plain(inner.locator(node.selector));
    }
  }
}

export function projectExpression(
  page: Page,
  expression: LocatorExpression,
  options: ProjectionOptions,
): ProjectedLocator {
  return project(page, expression, options);
}

function requireComposable(projected: ProjectedLocator): PwLocator {
  if (projected.composable !== null) return projected.composable;
  if (projected.displayValue !== null) {
    throw new EngineError('UNSUPPORTED_CAPABILITY', DISPLAY_VALUE_COMPOSITION_MESSAGE, {
      retryable: false,
    });
  }
  return projected.locator;
}

export async function applyPostSteps<T>(
  matches: readonly T[],
  steps: readonly PostStep[],
  passesFilter: (match: T, options: PwFilterOptions) => Promise<boolean>,
): Promise<readonly T[]> {
  let selected = matches;
  for (const step of steps) {
    if (step.kind === 'index') {
      const { index } = step;
      if (index === 'first') selected = selected.slice(0, 1);
      else if (index === 'last') selected = selected.slice(-1);
      else selected = index < selected.length ? [selected[index]!] : [];
      continue;
    }
    const kept: T[] = [];
    for (const match of selected) {
      if (await passesFilter(match, step.options)) kept.push(match);
    }
    selected = kept;
  }
  return selected;
}

export function frameSelectors(expression: LocatorExpression): string[] {
  switch (expression.kind) {
    case 'union': {
      const left = frameSelectors(expression.left);
      const right = frameSelectors(expression.right);
      if (left.length !== right.length || left.some((selector, index) => selector !== right[index])) {
        throw new EngineError('UNSUPPORTED_CAPABILITY', 'locator.or requires both branches in the same document', {
          retryable: false,
        });
      }
      return left;
    }
    case 'query':
      return expression.scope === undefined ? [] : frameSelectors(expression.scope);
    case 'filter':
    case 'index':
      return frameSelectors(expression.source);
    case 'custom': {
      const node = webNode(expression);
      if (node.type === 'frame') return [node.selector, ...frameSelectors(node.source)];
      return node.scope === undefined ? [] : frameSelectors(node.scope);
    }
  }
}
