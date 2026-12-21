import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import { insideProjectRoot, realpathOfExisting } from '@e2e-dev/core/lib/internal/paths';
import { RUNNER } from '../../internal/project-package.ts';
import { MISSING_SKILL_MESSAGE, SHIPPED_SKILL_FILES, SKILL_NAME, type SkillFile } from '../skill.ts';
import { posixRelative } from './ci.ts';

interface SkillLocation {
  readonly dir: string;
  readonly hint: string;
  readonly linksTo?: string;
}

export const SKILL_LOCATIONS: readonly SkillLocation[] = [
  { dir: '.agents/skills', hint: 'Codex, Cursor, Copilot, Gemini CLI, OpenCode, Zed, and most other agents' },
  { dir: '.claude/skills', hint: 'Claude Code, as a symlink into .agents/skills when both are chosen', linksTo: '.agents/skills' },
];

interface SkillLink {
  readonly relative: string;
  readonly target: string;
}

interface SkillObstacle {
  readonly relative: string;
  readonly kind: 'directory' | 'file';
}

interface SkillInstallBase {
  readonly relative: string;
  readonly existing: boolean;
  readonly links: readonly SkillLink[];
  readonly obstacles: readonly SkillObstacle[];
}

interface SkillCopy extends SkillInstallBase {
  readonly kind: 'copy';
  readonly files: readonly { readonly absolute: string; readonly content: string }[];
  readonly retired: readonly string[];
}

interface SkillSymlink extends SkillInstallBase {
  readonly kind: 'link';
  readonly target: string;
}

export type SkillInstall = SkillCopy | SkillSymlink;

export interface PackageSkillLink {
  readonly dir: string;
  readonly name: string;
}

export function findPackageSkillLinks(cwd: string): PackageSkillLink[] {
  return SKILL_LOCATIONS.flatMap(({ dir }) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(path.join(cwd, dir), { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isSymbolicLink() && leadsToPackageSkill(path.join(cwd, dir, entry.name)))
      .map((entry) => ({ dir, name: entry.name }))
      .toSorted((a, b) => a.name.localeCompare(b.name));
  });
}

export function findDuplicateSkills(cwd: string, links: readonly PackageSkillLink[]): PackageSkillLink[] {
  return links.filter((link) =>
    link.name !== SKILL_NAME
    && !links.some((other) => other.dir === link.dir && other.name === SKILL_NAME)
    && holdsSkill(cwd, link.dir),
  );
}

export function describeDuplicate(link: PackageSkillLink): string {
  const rename = link.name.startsWith('pnpm-') ? ' and run pnpm install --force' : '';
  return `Two e2e skills in ${link.dir}: ${SKILL_NAME} and ${link.name}, the link to the installed e2e; delete ${link.dir}/${SKILL_NAME}${rename}`;
}

export function holdsSkill(cwd: string, dir: string): boolean {
  return existsSync(path.join(cwd, dir, SKILL_NAME, 'SKILL.md'));
}

export function linkedAtSkillName(links: readonly PackageSkillLink[], dir: string): boolean {
  return links.some((link) => link.dir === dir && link.name === SKILL_NAME);
}

export function findInstalledSkillDirs(cwd: string): string[] {
  return SKILL_LOCATIONS.map((location) => location.dir).filter((dir) => existsSync(path.join(cwd, dir, SKILL_NAME)));
}

export function splitSkillDirs(dirs: readonly string[]): { copies: string[]; links: { dir: string; linksTo: string }[] } {
  const links = SKILL_LOCATIONS.flatMap((location) =>
    location.linksTo !== undefined && dirs.includes(location.dir) && dirs.includes(location.linksTo)
      ? [{ dir: location.dir, linksTo: location.linksTo }]
      : [],
  );
  return { copies: dirs.filter((dir) => !links.some((link) => link.dir === dir)), links };
}

export function planSkillInstall(cwd: string, dirs: readonly string[], bundled: readonly SkillFile[]): SkillInstall[] {
  if (dirs.length > 0 && bundled.length === 0) throw new Error(MISSING_SKILL_MESSAGE);
  const installs: SkillInstall[] = [];
  for (const dir of dirs) {
    const root = path.join(cwd, dir, SKILL_NAME);
    const files = bundled.map((file) => ({ absolute: path.join(root, file.relative), content: file.content }));
    const { links, obstacles } = findBlockers(cwd, root, files.map((file) => file.absolute));
    const retired = links.length > 0 ? [] : retiredFiles(cwd, root, bundled);
    const current = links.length === 0 && obstacles.length === 0 && retired.length === 0
      && files.every((file) => currentContent(file.absolute) === file.content);
    if (current) continue;
    installs.push({ kind: 'copy', relative: `${dir}/${SKILL_NAME}`, existing: existsSync(root), files, retired, links, obstacles });
  }
  return installs;
}

export function writeSkillCopy(cwd: string, install: SkillCopy): void {
  for (const file of install.files) {
    mkdirSync(path.dirname(file.absolute), { recursive: true });
    writeFileSync(file.absolute, file.content, 'utf8');
  }
  const root = path.join(cwd, install.relative);
  for (const relative of install.retired) {
    const absolute = path.join(root, relative);
    unlinkSync(absolute);
    for (let parent = path.dirname(absolute); parent !== root && readdirSync(parent).length === 0; parent = path.dirname(parent)) {
      rmdirSync(parent);
    }
  }
}

export function describeCopy(install: SkillCopy): string {
  const count = `${install.files.length} ${install.files.length === 1 ? 'file' : 'files'}`;
  return install.retired.length === 0 ? count : `${count}; removed ${install.retired.join(', ')}`;
}

export function holdsCopyAfter(dir: string, planned: readonly SkillInstall[], going: readonly SkillInstall[]): boolean {
  const relative = `${dir}/${SKILL_NAME}`;
  return going.some((install) => install.relative === relative) || !planned.some((install) => install.relative === relative);
}

export function planSkillLink(
  cwd: string,
  dir: string,
  canonicalDir: string,
  bundled: readonly SkillFile[],
  ready: boolean,
): SkillInstall | undefined {
  const link = path.join(cwd, dir, SKILL_NAME);
  const canonical = path.join(cwd, canonicalDir, SKILL_NAME);
  if (ready && leadsTo(link, canonical)) return undefined;
  const entry = lstatOrUndefined(link);
  const linkable = entry === undefined || entry.isSymbolicLink() || (entry.isDirectory() && holdsOnlyBundled(link, bundled));
  if (!ready || !linkable) return planSkillInstall(cwd, [dir], bundled)[0];
  const blocker = firstBlocker(cwd, path.dirname(link), 'directory')
    ?? (entry?.isSymbolicLink() ? { kind: 'link' as const, absolute: link } : undefined);
  const found = describeBlocker(cwd, link, link, blocker);
  return {
    kind: 'link',
    relative: `${dir}/${SKILL_NAME}`,
    existing: entry?.isDirectory() === true,
    target: posixRelative(path.dirname(link), canonical),
    links: found !== undefined && 'link' in found ? [found.link] : [],
    obstacles: found !== undefined && 'obstacle' in found ? [found.obstacle] : [],
  };
}

export function replaceableLinks(install: SkillInstall): boolean {
  return install.links.every((link) => link.relative.startsWith(install.relative));
}

export function describeLinks(install: SkillInstall): string {
  const links = install.links.map((link) => `${link.relative} -> ${link.target}`).join(', ');
  const [only] = install.links;
  return install.links.length === 1 && only?.relative === install.relative ? links : `${install.relative}/ (${links})`;
}

export function linkReplaces(install: SkillInstall, verb: 'replacing' | 'replaced'): string {
  if (install.links.length === 0 && !install.existing) return '';
  const what = install.links.length > 0 ? 'the symlink' : 'the copy';
  return ` (${verb} ${what})`;
}

export function describeObstacles(install: SkillInstall): string {
  return `${install.relative}/ (${install.obstacles.map((obstacle) => `${obstacle.relative} is a ${obstacle.kind}`).join(', ')})`;
}

function retiredFiles(cwd: string, root: string, bundled: readonly SkillFile[]): string[] {
  const shipped = new Set(bundled.map((file) => file.relative));
  return SHIPPED_SKILL_FILES.filter((relative) => {
    if (shipped.has(relative)) return false;
    const absolute = path.join(root, relative);
    return lstatOrUndefined(absolute)?.isFile() === true && firstBlocker(cwd, absolute, 'file') === undefined && insideProjectRoot(cwd, absolute);
  });
}

function leadsToPackageSkill(entry: string): boolean {
  let real: string;
  try {
    real = realpathSync(entry);
  } catch {
    return false;
  }
  return real.split(path.sep).slice(-4).join('/') === `node_modules/${RUNNER}/skills/${SKILL_NAME}` && existsSync(path.join(real, 'SKILL.md'));
}

function currentContent(absolute: string): string | undefined {
  try {
    return readFileSync(absolute, 'utf8');
  } catch {
    return undefined;
  }
}

function leadsTo(link: string, canonical: string): boolean {
  return realpathOfExisting(link) === realpathOfExisting(canonical);
}

function holdsOnlyBundled(root: string, bundled: readonly SkillFile[]): boolean {
  const shipped = [...bundled.map((file) => file.relative), ...SHIPPED_SKILL_FILES];
  return readdirSync(root, { recursive: true, withFileTypes: true }).every((entry) => {
    const relative = posixRelative(root, path.join(entry.parentPath, entry.name));
    return entry.isDirectory() ? shipped.some((file) => file.startsWith(`${relative}/`)) : entry.isFile() && shipped.includes(relative);
  });
}

type Blocker = { readonly kind: 'link' | SkillObstacle['kind']; readonly absolute: string };

function findBlockers(cwd: string, root: string, files: readonly string[]): Pick<SkillInstallBase, 'links' | 'obstacles'> {
  const links = new Map<string, SkillLink>();
  const obstacles = new Map<string, SkillObstacle>();
  for (const file of files) {
    const found = describeBlocker(cwd, root, file, firstBlocker(cwd, file, 'file'));
    if (found === undefined) continue;
    if ('link' in found) links.set(found.link.relative, found.link);
    else obstacles.set(found.obstacle.relative, found.obstacle);
  }
  return { links: [...links.values()], obstacles: [...obstacles.values()] };
}

function describeBlocker(
  cwd: string,
  root: string,
  file: string,
  blocker: Blocker | undefined,
): { link: SkillLink } | { obstacle: SkillObstacle } | undefined {
  if (blocker === undefined) {
    if (insideProjectRoot(cwd, file)) return undefined;
    return { link: { relative: posixRelative(cwd, file), target: realpathOfExisting(file) } };
  }
  if (blocker.kind === 'link') return { link: { relative: posixRelative(cwd, blocker.absolute), target: linkTarget(blocker.absolute) } };
  return { obstacle: { relative: posixRelative(root, blocker.absolute), kind: blocker.kind } };
}

function firstBlocker(cwd: string, target: string, wants: 'file' | 'directory'): Blocker | undefined {
  const segments = path.relative(cwd, target).split(path.sep);
  let current = cwd;
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    const entry = lstatOrUndefined(current);
    if (entry === undefined) return undefined;
    if (entry.isSymbolicLink()) return { kind: 'link', absolute: current };
    const wantsFile = wants === 'file' && index === segments.length - 1;
    if (wantsFile && entry.isDirectory()) return { kind: 'directory', absolute: current };
    if (!wantsFile && !entry.isDirectory()) return { kind: 'file', absolute: current };
  }
  return undefined;
}

function lstatOrUndefined(target: string): Stats | undefined {
  try {
    return lstatSync(target);
  } catch {
    return undefined;
  }
}

function linkTarget(link: string): string {
  return existsSync(link) ? realpathSync(link) : path.resolve(path.dirname(link), readlinkSync(link));
}
