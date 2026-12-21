import { DOCS_LANGUAGES } from '../docs-languages.ts';

export const MARKER = '<!-- e2e-docs-preview -->';

const MAX_LINKED_PAGES = 20;

export type ChangedFile = { path: string; changeType: string };

export type Preview =
  | { kind: 'ready'; url: string; sha: string; files: readonly ChangedFile[] }
  | { kind: 'failed'; sha: string; runUrl: string }
  | { kind: 'awaiting-approval'; sha: string }
  | { kind: 'head-moved'; requested: string; sha: string };

export function pagePath(file: string): string | undefined {
  const match = /^docs\/(.+)\.mdx$/.exec(file);
  if (!match?.[1] || /^(examples|snippets)\//.test(match[1])) return undefined;
  const page = match[1] === 'index' ? '' : match[1].replace(/\/index$/, '');
  return page ? `/docs/${page}` : '/docs';
}

function translated(path: string): boolean {
  return DOCS_LANGUAGES.includes(path.split('/')[2] ?? '');
}

function changedPages(files: readonly ChangedFile[]): string[] {
  const paths = files
    .filter(({ path, changeType }) => changeType !== 'DELETED' && /^[\w./-]+$/.test(path))
    .map(({ path }) => pagePath(path))
    .filter((path) => path !== undefined);
  return [...new Set([...paths.filter((path) => !translated(path)), ...paths.filter(translated)])];
}

function command(sha: string): string {
  return `\`/docs-preview ${sha}\``;
}

export function formatComment(preview: Preview): string {
  const short = preview.sha.slice(0, 7);
  const lines = [MARKER, '### Docs preview', ''];
  switch (preview.kind) {
    case 'failed':
      lines.push(`The preview of ${short} failed to build. [Logs](${preview.runUrl})`);
      break;
    case 'awaiting-approval':
      lines.push(
        `The site runs each docs page as code, so a fork's pull request is previewed only after a maintainer reads it. To preview ${short}, comment ${command(preview.sha)}.`,
      );
      break;
    case 'head-moved':
      lines.push(
        `Not previewed: the command named ${preview.requested.slice(0, 7)}, but the pull request's head is ${short}. Read the new commits, then comment ${command(preview.sha)}.`,
      );
      break;
    case 'ready': {
      const base = preview.url.replace(/\/$/, '');
      lines.push(`Built from ${short}: ${base}/docs`);
      const pages = changedPages(preview.files);
      const examples = preview.files.some(({ path }) => path === 'examples/examples.json' || path.startsWith('examples/icons/'));
      if (pages.length > 0 || examples) {
        lines.push('', 'Changed pages:', '');
        for (const path of pages.slice(0, MAX_LINKED_PAGES)) lines.push(`- [\`${path}\`](${base}${path})`);
        if (pages.length > MAX_LINKED_PAGES) lines.push(`- and ${pages.length - MAX_LINKED_PAGES} more`);
        if (examples) lines.push(`- [\`/examples\`](${base}/examples)`);
      }
    }
  }
  return lines.join('\n');
}
