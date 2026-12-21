const FENCE = /^ *(`{3,}|~{3,})/;
const MIN_REPEAT_LENGTH = 12;
const TAG_ONLY = /^<\/?[A-Za-z][^<>]*>$/;

export const FRONTMATTER = /^---\n([\s\S]*?)\n---\n/;

export function split(source: string): { prose: string[]; code: string[] } {
  const prose: string[] = [];
  const code: string[] = [];
  let open: { fence: string; lines: string[] } | undefined;
  for (const line of source.split('\n')) {
    const fence = FENCE.exec(line)?.[1];
    if (open) {
      open.lines.push(line);
      if (fence && fence[0] === open.fence[0] && fence.length >= open.fence.length && line.trim() === fence) {
        code.push(open.lines.join('\n'));
        open = undefined;
      }
    } else if (fence) {
      open = { fence, lines: [line] };
    }
    prose.push(open || fence ? '' : line);
  }
  return { prose, code };
}

export function repeatedLines(source: string): { line: number; text: string }[] {
  const frontmatter = FRONTMATTER.exec(source)?.[0] ?? '';
  const offset = frontmatter.split('\n').length - 1;
  const repeats: { line: number; text: string }[] = [];
  let above = '';
  for (const [index, raw] of split(source.slice(frontmatter.length)).prose.entries()) {
    const text = raw.trim();
    if (text.length >= MIN_REPEAT_LENGTH && !TAG_ONLY.test(text) && above.endsWith(text)) {
      repeats.push({ line: offset + index + 1, text });
    }
    above = text;
  }
  return repeats;
}
