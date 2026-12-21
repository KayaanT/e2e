import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';
import { docsPath, pages, read } from './docs-pages.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DOCS = join(ROOT, 'docs');
const FRONTMATTER = /^---\n[\s\S]*?\n---\n/;

function body(path: string): string {
  return read(path).replace(FRONTMATTER, (frontmatter) => frontmatter.replace(/[^\n]/g, ''));
}

const problems: string[] = [];
const all = pages(DOCS);

for (const path of all) {
  const file = docsPath(path);
  try {
    await compile(body(path), { remarkPlugins: [remarkGfm] });
  } catch (error) {
    const { line, column, reason, message } = error as {
      line?: number;
      column?: number;
      reason?: string;
      message: string;
    };
    const where = line === undefined ? file : `${file}:${line}:${column ?? 1}`;
    problems.push(`docs/${where}: ${reason ?? message}`);
  }
}

if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n\nSee authoring-docs, "Showing less at one time".\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`docs mdx: ${all.length} pages compile as standard MDX\n`);
}
