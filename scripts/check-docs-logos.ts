import { existsSync } from 'node:fs';
import { basename, join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { docsPath, pages, read } from './docs-pages.ts';
import { split } from './docs-prose.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DOCS = join(ROOT, 'docs');
const SITE = 'https://e2e.com/docs';
const CARD_DIR = '/images/integrations/';

const SECTIONS: { dir: string; overview: string }[] = [
  { dir: 'integrations', overview: 'integrations/index.mdx' },
  { dir: 'ci', overview: 'ci.mdx' },
  { dir: 'migrate', overview: 'migrate/index.mdx' },
];

const CARD = /<Card\b[^>]*>/g;
const JSX_COMMENT = /\{\/\*[\s\S]*?\*\/\}/g;

function rendered(source: string): string {
  return split(source).prose.join('\n').replace(JSX_COMMENT, (comment) => comment.replace(/[^\n]/g, ''));
}

function hasFrontmatterIcon(source: string): boolean {
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(source)?.[1] ?? '';
  return /^["']?icon["']?\s*:/m.test(frontmatter);
}

function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
}

function route(href: string): string {
  const path = href.startsWith(SITE) ? href.slice(SITE.length) : href;
  return path.replace(/[#?].*$/, '').replace(/(.)\/$/, '$1');
}

function checkLogo(where: string, what: string, icon: string | undefined, dir: string): string[] {
  if (!icon) return [`${where}: no ${what}; add a logo under docs${dir}`];
  if (!posix.normalize(icon).startsWith(dir)) return [`${where}: ${what} is "${icon}"; use the vendor's logo under docs${dir}`];
  if (!existsSync(join(DOCS, icon))) return [`${where}: ${what} "${icon}" does not exist`];
  return [];
}

const problems: string[] = [];
const vendorPages = new Map<string, string>();

for (const { dir } of SECTIONS) {
  for (const path of pages(join(DOCS, dir))) {
    if (basename(path) === 'index.mdx') continue;
    const file = relative(ROOT, path);
    vendorPages.set(`/${docsPath(path).replace(/\.mdx$/, '')}`, file);
  }
}

const carded = new Map<string, Set<string>>();
for (const path of pages(DOCS)) {
  const raw = read(path);
  if (hasFrontmatterIcon(raw)) problems.push(`${relative(ROOT, path)}: remove \`icon:\` from the frontmatter; the sidebar shows no icons`);
  const source = rendered(raw);
  const page = docsPath(path);
  for (const match of source.matchAll(CARD)) {
    const href = attribute(match[0], 'href');
    const target = href === undefined ? undefined : route(href);
    if (!target || !vendorPages.has(target)) continue;
    let targets = carded.get(page);
    if (!targets) carded.set(page, (targets = new Set()));
    targets.add(target);
    const line = source.slice(0, match.index).split('\n').length;
    const where = `${relative(ROOT, path)}:${line}`;
    problems.push(...checkLogo(where, `card icon for ${target}`, attribute(match[0], 'icon'), CARD_DIR));
  }
}

for (const { dir, overview } of SECTIONS) {
  for (const [target, file] of vendorPages) {
    if (!target.startsWith(`/${dir}/`) || carded.get(overview)?.has(target)) continue;
    problems.push(`${file}: no <Card href="${target}"> on docs/${overview}; add one with its logo under docs${CARD_DIR}`);
  }
}

if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`docs logos: ${vendorPages.size} vendor pages have card logos, no page sets a sidebar icon\n`);
}
