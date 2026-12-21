import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_NAME = 'e2e';

export const MISSING_SKILL_MESSAGE = 'this installation ships no skill files; reinstall e2e';

export const SHIPPED_SKILL_FILES: readonly string[] = [
  'SKILL.md',
  'references/agent.md',
  'references/bug-bash.md',
  'references/debugging.md',
  'references/explore.md',
  'references/mcp.md',
  'references/running.md',
  'references/setup.md',
  'references/writing-tests.md',
];

function skillDirectory(): string | undefined {
  for (const candidate of ['../../skills/e2e/', '../../../../skills/e2e/']) {
    const dir = fileURLToPath(new URL(candidate, import.meta.url));
    if (existsSync(path.join(dir, 'SKILL.md'))) return dir;
  }
  return undefined;
}

export function packagedSkillDirectory(packageDir: string): string | undefined {
  const dir = path.join(packageDir, 'skills', SKILL_NAME);
  return existsSync(path.join(dir, 'SKILL.md')) ? dir : undefined;
}

export interface SkillFile {
  readonly relative: string;
  readonly content: string;
}

export function readSkillFiles(from?: string): readonly SkillFile[] {
  const root = from ?? skillDirectory();
  if (root === undefined) return [];
  const files: SkillFile[] = [];
  const walk = (dir: string): void => {
    const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(absolute);
      else files.push({ relative: path.relative(root, absolute).split(path.sep).join('/'), content: readFileSync(absolute, 'utf8') });
    }
  };
  walk(root);
  return [...files.filter((file) => file.relative === 'SKILL.md'), ...files.filter((file) => file.relative !== 'SKILL.md')];
}

export function readSkillOverview(from?: string): string | undefined {
  return readSkillFiles(from)
    .find((file) => file.relative === 'SKILL.md')
    ?.content.replace(/^---\n[\s\S]*?\n---\n+/, '');
}
