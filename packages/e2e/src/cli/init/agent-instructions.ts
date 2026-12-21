import { appendFileSync, lstatSync, readFileSync, statSync, type Stats } from 'node:fs';
import path from 'node:path';
import { onDiskPath, realpathOfExisting } from '@e2e-dev/core/lib/internal/paths';
import { SKILL_NAME } from '../skill.ts';
import type { SkillInstall } from './agent-skill.ts';

const INSTRUCTIONS_FILES: readonly { readonly file: string; readonly skillDir: string }[] = [
  { file: 'AGENTS.md', skillDir: '.agents/skills' },
  { file: 'CLAUDE.md', skillDir: '.claude/skills' },
];

type Encoding = 'utf8' | 'utf16le' | 'utf16be';

interface InstructionsText {
  readonly content: string;
  readonly encoding: Encoding;
}

interface InstructionsWrite {
  readonly relative: string;
  readonly existing: boolean;
  readonly absolute: string;
  readonly line: string;
  readonly appended: Buffer;
}

interface InstructionsFallback extends InstructionsWrite {
  readonly after: string;
}

interface InstructionsLink {
  readonly relative: string;
  readonly target: string;
}

interface InstructionsObstacle {
  readonly relative: string;
  readonly reason: string;
}

export interface InstructionsPlan {
  readonly writes: readonly InstructionsWrite[];
  readonly fallbacks: readonly InstructionsFallback[];
  readonly links: readonly InstructionsLink[];
  readonly obstacles: readonly InstructionsObstacle[];
}

interface InstructionsOutcome {
  readonly write: InstructionsWrite;
  readonly error: string | undefined;
}

type InstructionsEntry =
  | { readonly kind: 'missing' }
  | { readonly kind: 'obstacle'; readonly reason: string }
  | { readonly kind: 'file'; readonly text: InstructionsText }
  | { readonly kind: 'link'; readonly text: InstructionsText | undefined };

export function planAgentInstructions(cwd: string, skillDirs: readonly string[], going: readonly SkillInstall[]): InstructionsPlan {
  const goingPaths = new Set(going.map((install) => onDiskPath(path.join(cwd, install.relative))));
  const held = skillDirs.filter((dir) =>
    isFile(path.join(cwd, skillFile(dir))) || goingPaths.has(onDiskPath(path.join(cwd, dir, SKILL_NAME))),
  );
  const mentions = held.map(skillFile);
  const files = INSTRUCTIONS_FILES.filter(({ skillDir }) => held.includes(skillDir)).map(({ file, skillDir }) => {
    const absolute = path.join(cwd, file);
    return { file, skillDir, absolute, entry: inspect(absolute) };
  });
  const pointed = new Set<string>();
  for (const { absolute, entry } of files) {
    const text = entry.kind === 'file' || entry.kind === 'link' ? entry.text : undefined;
    if (text !== undefined && namesSkillFile(cwd, text.content, mentions)) pointed.add(onDiskPath(absolute));
  }
  const writes: InstructionsWrite[] = [];
  const fallbacks: InstructionsFallback[] = [];
  const obstacles: InstructionsObstacle[] = [];
  const planned = new Map<string, string>();
  for (const { file, skillDir, absolute, entry } of files) {
    if (entry.kind === 'obstacle') obstacles.push({ relative: file, reason: entry.reason });
    if (entry.kind === 'obstacle' || entry.kind === 'link' || pointed.has(onDiskPath(absolute))) continue;
    const text: InstructionsText = entry.kind === 'file' ? entry.text : { content: '', encoding: 'utf8' };
    const imported = importedFiles(cwd, text.content);
    if (imported.some((target) => pointed.has(target))) continue;
    const line = `End-to-end tests use e2e; read ${skillFile(skillDir)} before writing or running one.`;
    const write = { relative: file, existing: entry.kind === 'file', absolute, line, appended: encode(appendedLine(text.content, line), text.encoding) };
    const after = imported.map((target) => planned.get(target)).find((relative) => relative !== undefined);
    if (after === undefined) {
      writes.push(write);
      planned.set(onDiskPath(absolute), file);
    } else {
      fallbacks.push({ ...write, after });
    }
  }
  const links = files
    .filter(({ absolute, entry }) => entry.kind === 'link' && !pointed.has(onDiskPath(absolute)) && !planned.has(onDiskPath(absolute)))
    .map(({ file, absolute }) => ({ relative: file, target: realpathOfExisting(absolute) }));
  return { writes, fallbacks, links, obstacles };
}

export function writeAgentInstructions(plan: InstructionsPlan): InstructionsOutcome[] {
  const attempt = (write: InstructionsWrite): InstructionsOutcome => {
    try {
      appendFileSync(write.absolute, write.appended);
      return { write, error: undefined };
    } catch (cause) {
      return { write, error: cause instanceof Error ? cause.message : String(cause) };
    }
  };
  const outcomes = plan.writes.map(attempt);
  const failed = new Set(outcomes.filter((outcome) => outcome.error !== undefined).map((outcome) => outcome.write.relative));
  return [...outcomes, ...plan.fallbacks.filter((fallback) => failed.has(fallback.after)).map(attempt)];
}

function skillFile(skillDir: string): string {
  return `${skillDir}/${SKILL_NAME}/SKILL.md`;
}

const PATH_CHARACTER = /[\w.~/\\-]/u;

function namesSkillFile(cwd: string, content: string, mentions: readonly string[]): boolean {
  return mentions.some((mention) => {
    const target = onDiskPath(path.join(cwd, mention));
    for (let at = content.indexOf(mention); at !== -1; at = content.indexOf(mention, at + 1)) {
      if (/^(?:[\w/\\-]|\.\w)/u.test(content.slice(at + mention.length, at + mention.length + 2))) continue;
      let start = at;
      while (start > 0 && PATH_CHARACTER.test(content.charAt(start - 1))) start -= 1;
      if (onDiskPath(path.resolve(cwd, content.slice(start, at + mention.length))) === target) return true;
    }
    return false;
  });
}

function importedFiles(cwd: string, content: string): string[] {
  const imported: string[] = [];
  let fence: string | undefined;
  for (const line of content.split(/\r?\n/u)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence !== undefined) {
      if (marker !== undefined && marker.startsWith(fence) && line.trim() === marker) fence = undefined;
      continue;
    }
    if (marker !== undefined) {
      fence = marker;
      continue;
    }
    const target = /^@(\S+)[ \t]*$/u.exec(line)?.[1];
    if (target !== undefined) imported.push(onDiskPath(path.resolve(cwd, target)));
  }
  return imported;
}

function appendedLine(content: string, line: string): string {
  if (content === '') return `${line}\n`;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  if (/\n\r?\n$/u.test(content)) return `${line}${eol}`;
  const gap = content.endsWith('\n') ? eol : `${eol}${eol}`;
  return `${gap}${line}${eol}`;
}

function encode(text: string, encoding: Encoding): Buffer {
  return encoding === 'utf16be' ? Buffer.from(text, 'utf16le').swap16() : Buffer.from(text, encoding);
}

function inspect(absolute: string): InstructionsEntry {
  const entry = lstatOrUndefined(absolute);
  if (entry === undefined) return { kind: 'missing' };
  if (entry.isSymbolicLink()) {
    const read = isFile(absolute) ? readText(absolute) : undefined;
    return { kind: 'link', text: read !== undefined && 'content' in read ? read : undefined };
  }
  if (!entry.isFile()) return { kind: 'obstacle', reason: 'not a file' };
  const read = readText(absolute);
  return 'content' in read ? { kind: 'file', text: read } : { kind: 'obstacle', reason: read.reason };
}

function readText(absolute: string): InstructionsText | { readonly reason: string } {
  let bytes: Buffer;
  try {
    bytes = readFileSync(absolute);
  } catch {
    return { reason: 'unreadable' };
  }
  if (bytes.length >= 4 && (bytes.readUInt32LE(0) === 0xfeff || bytes.readUInt32BE(0) === 0xfeff)) return { reason: 'UTF-32' };
  const bom = bytes.length >= 2 ? bytes.readUInt16BE(0) : undefined;
  if (bom !== 0xfeff && bom !== 0xfffe) return { content: bytes.toString('utf8').replace(/^\uFEFF/u, ''), encoding: 'utf8' };
  const encoding = bom === 0xfffe ? 'utf16le' : 'utf16be';
  if (bytes.length % 2 !== 0) return { reason: 'not valid UTF-16' };
  const units = encoding === 'utf16be' ? Buffer.from(bytes.subarray(2)).swap16() : bytes.subarray(2);
  return { content: units.toString('utf16le'), encoding };
}

function isFile(target: string): boolean {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}

function lstatOrUndefined(target: string): Stats | undefined {
  try {
    return lstatSync(target);
  } catch {
    return undefined;
  }
}
