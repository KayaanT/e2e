import { types } from 'node:util';
import type { TextPattern } from '../engine/contract.ts';
import type { TextMatch } from '../types.ts';
import { sanitizeText, TestError } from './errors.ts';
import { compilePattern } from './regexp.ts';

export type { TextPattern };

export function bound(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${text.slice(0, end)}…`;
}

export function boundIsAmbiguous(text: string, maxChars: number): boolean {
  return text.length > maxChars || (text.length >= maxChars - 1 && text.endsWith('…'));
}

export function normalizeText(text: string): string {
  if (!/\s\s|[^\S ]/u.test(text)) return text.trim();
  return text.replace(/\s+/gu, ' ').trim();
}

export function collapseText(text: string): string {
  return normalizeText(sanitizeText(text));
}

export function isTextMatch(value: unknown): value is TextMatch {
  return typeof value === 'string' || types.isRegExp(value);
}

/**
 * Converts a public TextMatch plus options into the wire TextPattern form.
 * Anything but a string or a RegExp (from any realm), such as a
 * Playwright-style predicate, is `INVALID_ARGUMENT`: read as a regexp it would
 * have no source and match everything.
 */
export function toTextPattern(match: TextMatch, options?: { exact?: boolean }): TextPattern {
  if (typeof match === 'string') {
    return { kind: 'string', value: match, exact: options?.exact ?? true };
  }
  if (!types.isRegExp(match)) {
    throw new TestError('INVALID_ARGUMENT', `pattern must be a string or RegExp, got ${typeof match}`);
  }
  return { kind: 'regexp', source: match.source, flags: normalizeRegexpFlags(match.flags) };
}

export function normalizeRegexpFlags(flags: string): string {
  const order = ['d', 'g', 'i', 'm', 's', 'u', 'v', 'y'];
  const present = new Set(flags.split(''));
  return order.filter((flag) => present.has(flag)).join('');
}

export interface TextComparison {
  readonly mode: 'equals' | 'contains';
  readonly normalize: boolean;
  readonly ignoreCase?: boolean | undefined;
}

const DEFAULT_MATCH_COMPARISON: TextComparison = { mode: 'equals', normalize: true };

/**
 * Matches normalized text against a pattern. String matching is exact by
 * default; `exact: false` is case-insensitive substring matching. Regular
 * expressions use ECMAScript semantics with lastIndex reset before every match.
 */
export function matchesText(actual: string, pattern: TextPattern): boolean {
  return compareText(actual, pattern, DEFAULT_MATCH_COMPARISON);
}

export function compileTextMatcher(
  pattern: TextPattern,
  comparison: TextComparison = DEFAULT_MATCH_COMPARISON,
): (actual: string) => boolean {
  const read = comparison.normalize ? normalizeText : (text: string): string => text;
  if (pattern.kind === 'regexp') {
    const { source, flags } = pattern;
    let test: ((input: string) => boolean) | undefined;
    return (actual) => {
      test ??= compilePattern(source, flags);
      return test(read(actual));
    };
  }
  if (!pattern.exact) {
    const needle = read(pattern.value).toLowerCase();
    return (actual) => read(actual).toLowerCase().includes(needle);
  }
  const fold = comparison.ignoreCase === true ? (text: string): string => text.toLowerCase() : (text: string): string => text;
  const expected = fold(read(pattern.value));
  return comparison.mode === 'equals'
    ? (actual) => fold(read(actual)) === expected
    : (actual) => fold(read(actual)).includes(expected);
}

export function compareText(actual: string, pattern: TextPattern, comparison: TextComparison): boolean {
  return compileTextMatcher(pattern, comparison)(actual);
}

export function withIgnoreCase(pattern: TextPattern, ignoreCase: boolean | undefined): TextPattern {
  if (pattern.kind !== 'regexp' || ignoreCase === undefined) return pattern;
  const flags = pattern.flags.replace('i', '');
  return { ...pattern, flags: normalizeRegexpFlags(ignoreCase ? `${flags}i` : flags) };
}

/** Renders a pattern for diagnostics. */
export function describePattern(pattern: TextPattern): string {
  if (pattern.kind === 'string') return JSON.stringify(pattern.value);
  return `/${pattern.source}/${pattern.flags}`;
}
