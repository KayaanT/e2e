import { collapseText } from '@e2e-dev/core/lib/internal/text';
import { ellipsize, formatMinutes } from './format.ts';

export const MAX_CELL_CHARS = 240;
export const MAX_PATH_CHARS = 200;
export const MAX_TITLE_CHARS = 120;
export const MAX_ID_CHARS = 64;
export const MAX_LABEL_CHARS = 60;

const LINKABLE_TOKEN = /@[A-Za-z0-9]|#\d|\bGH-\d|:\/\/|\bwww\./i;

const BLOCK_OPENER = /^(\d{1,9})([.)])(?=\s|$)|^[#+=_-]/;

const WORD_CHAR = /[\p{L}\p{N}]/u;

export interface MarkdownPlace {
  readonly table?: boolean | undefined;
}

export function cell(text: string, max = MAX_CELL_CHARS, place: MarkdownPlace = {}): string {
  const line = ellipsize(collapseText(text), max)
    .split(' ')
    .map((token) => (LINKABLE_TOKEN.test(token) ? codeSpan(token, place) : escapeInline(token)))
    .join(' ');
  return line.replace(BLOCK_OPENER, (opener, digits: string | undefined, mark: string | undefined) =>
    digits === undefined ? `\\${opener}` : `${digits}\\${mark}`,
  );
}

function escapeInline(text: string): string {
  return text
    .replace(/[\\`*[\]~|]/g, (char) => `\\${char}`)
    .replace(/_+/g, escapeEdgeUnderscores)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeEdgeUnderscores(run: string, offset: number, token: string): string {
  const before = token[offset - 1];
  const after = token[offset + run.length];
  if (before === undefined && after === undefined) return run;
  if (before !== undefined && after !== undefined && WORD_CHAR.test(before) && WORD_CHAR.test(after)) return run;
  return run.replaceAll('_', '\\_');
}

function codeSpan(text: string, place: MarkdownPlace): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (run) => run[0].length));
  const fence = '`'.repeat(longest + 1);
  const inner = place.table === true ? text.replaceAll('|', '\\|') : text;
  return longest === 0 ? `${fence}${inner}${fence}` : `${fence} ${inner} ${fence}`;
}

export function code(text: string, max = MAX_CELL_CHARS, place: MarkdownPlace = {}): string {
  return codeSpan(ellipsize(collapseText(text), max), place);
}

function href(url: string): string {
  return collapseText(url).replace(/[\s()<>]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

export function link(text: string, url: string): string {
  return `[${text}](${href(url)})`;
}

export function formatDuration(ms: number): string {
  const rounded = Math.round(ms);
  if (rounded < 1_000) return `${rounded}ms`;
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  return formatMinutes(ms);
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
