const FOLD_RUN = 12;
const FOLD_CONTROL_RUN = 60;
const CONTROLS: ReadonlySet<string> = new Set([
  'button', 'checkbox', 'radio', 'switch', 'textbox', 'searchbox', 'combobox', 'listbox', 'slider', 'spinbutton', 'link',
  'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'disclosure', 'menubutton', 'colorwell', 'incrementor', 'key',
]);
const FOLD_HEAD = 6;
const FOLD_TAIL = 2;
const MAX_LINES = 250;
const MAX_CHARS = 24_000;

const NODE_LINE = /^( *)#(\S+)(?: (\S+))?/;
const STATES = /\[([^\]]*)\]$/;
const MARKED_STATES: readonly string[] = ['focused', 'selected'];
const MAX_MARKED = 3;

interface ListedNode {
  readonly depth: number;
  readonly role: string;
  readonly line: string;
  readonly hidden: boolean;
  readonly marks: readonly string[];
  readonly children: ListedNode[];
}

export interface FoldedListing {
  readonly text: string;
  readonly shown: number;
  readonly total: number;
  readonly overLimit: boolean;
}

function roleOf(token: string | undefined): string {
  if (token === undefined || token.startsWith('"') || token.startsWith('[') || token.includes('=')) return '';
  return token;
}

function parseListing(text: string): { readonly roots: ListedNode[]; readonly notes: string[] } {
  const roots: ListedNode[] = [];
  const notes: string[] = [];
  const stack: ListedNode[] = [];
  for (const line of text.split('\n')) {
    const match = NODE_LINE.exec(line);
    if (match === null) {
      if (line.trim() !== '') notes.push(line);
      continue;
    }
    const states = STATES.exec(line)?.[1]?.split(' ') ?? [];
    const node: ListedNode = {
      depth: match[1]?.length ?? 0,
      role: roleOf(match[3]),
      line,
      hidden: states.includes('hidden'),
      marks: MARKED_STATES.filter((state) => states.includes(state)),
      children: [],
    };
    while (stack.length > 0 && (stack.at(-1)?.depth ?? 0) >= node.depth) stack.pop();
    const parent = stack.at(-1);
    if (parent === undefined) roots.push(node);
    else parent.children.push(node);
    stack.push(node);
  }
  return { roots, notes };
}

function subtreeSize(node: ListedNode): number {
  let size = 1;
  for (const child of node.children) size += subtreeSize(child);
  return size;
}

function holdsMark(node: ListedNode, marks: ReadonlySet<string>): boolean {
  return node.marks.some((mark) => marks.has(mark)) || node.children.some((child) => !child.hidden && holdsMark(child, marks));
}

function markingStates(roots: readonly ListedNode[]): ReadonlySet<string> {
  const counts = new Map<string, number>();
  const count = (node: ListedNode): void => {
    if (node.hidden) return;
    for (const mark of node.marks) counts.set(mark, (counts.get(mark) ?? 0) + 1);
    for (const child of node.children) count(child);
  };
  for (const root of roots) count(root);
  return new Set([...counts].filter(([, carried]) => carried <= MAX_MARKED).map(([mark]) => mark));
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

export function foldListing(text: string): FoldedListing {
  const { roots, notes } = parseListing(text);
  const marks = markingStates(roots);
  const out: { readonly line: string; readonly node: boolean }[] = [];
  const pad = (depth: number): string => ' '.repeat(depth);
  const renderSiblings = (siblings: readonly ListedNode[], depth: number): void => {
    const shown = siblings.filter((sibling) => !sibling.hidden);
    let index = 0;
    while (index < shown.length) {
      const role = shown[index]?.role ?? '';
      let end = index;
      while (end < shown.length && shown[end]?.role === role) end += 1;
      const run = shown.slice(index, end);
      if (run.length > (CONTROLS.has(role) ? FOLD_CONTROL_RUN : FOLD_RUN)) {
        let folded: ListedNode[] = [];
        const flush = (): void => {
          if (folded.length === 0) return;
          const lines = folded.reduce((sum, node) => sum + subtreeSize(node), 0);
          out.push({ line: `${pad(depth)}… ${plural(folded.length, `more ${role === '' ? 'node' : role}`)} like these (${plural(lines, 'line')} folded)`, node: false });
          folded = [];
        };
        run.forEach((node, at) => {
          if (at < FOLD_HEAD || at >= run.length - FOLD_TAIL || holdsMark(node, marks)) {
            flush();
            render(node);
          } else {
            folded.push(node);
          }
        });
        flush();
      } else {
        for (const node of run) render(node);
      }
      index = end;
    }
    const hidden = siblings.filter((sibling) => sibling.hidden).reduce((sum, sibling) => sum + subtreeSize(sibling), 0);
    if (hidden > 0) out.push({ line: `${pad(depth)}… ${plural(hidden, 'hidden node')} (scrolled out or collapsed)`, node: false });
  };
  const render = (node: ListedNode): void => {
    out.push({ line: node.line, node: true });
    renderSiblings(node.children, node.depth + 1);
  };
  renderSiblings(roots, 0);
  const total = roots.reduce((sum, root) => sum + subtreeSize(root), 0);
  const capLine = (left: number): string => `… ${plural(left, 'more line')} not shown.`;
  const noteChars = notes.reduce((sum, note) => sum + note.length + 1, 0);
  const fits = (lines: number, chars: number): boolean => lines + notes.length <= MAX_LINES && chars + noteChars <= MAX_CHARS;
  let kept = 0;
  let chars = 0;
  while (kept < out.length && fits(kept + 1, chars + (out[kept]?.line.length ?? 0) + 1)) {
    chars += (out[kept]?.line.length ?? 0) + 1;
    kept += 1;
  }
  if (kept < out.length) {
    while (kept > 0 && !fits(kept + 1, chars + capLine(out.length - kept).length + 1)) {
      kept -= 1;
      chars -= (out[kept]?.line.length ?? 0) + 1;
    }
  }
  const listed = out.slice(0, kept);
  const lines = listed.map((entry) => entry.line);
  if (kept < out.length) lines.push(capLine(out.length - kept));
  return { text: [...lines, ...notes].join('\n'), shown: listed.filter((entry) => entry.node).length, total, overLimit: text.split('\n').length > MAX_LINES || text.length > MAX_CHARS };
}
