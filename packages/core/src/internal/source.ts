import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** A position in a source file. Absolute in a `StackFrame`, project-relative POSIX in a `SourceLocation`. */
export interface StackFrame {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

/** A position the report keeps: the file relative to the project root, POSIX separators, one-based line and column. */
export type SourceLocation = StackFrame;

const FRAME_PATTERN = /^((?:file:\/{0,2})?\/[^):]+):(\d+):(\d+)\)?\s*$/;

export function projectRelativePath(projectRoot: string, file: string): string | undefined {
  const relative = path.relative(projectRoot, file);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return undefined;
  }
  return relative.split(path.sep).join('/');
}

export function userFrame(stack: string | undefined, projectRoot: string | undefined): StackFrame | undefined {
  if (stack === undefined || projectRoot === undefined) return undefined;
  for (const raw of stack.split('\n')) {
    const slash = raw.indexOf('/');
    if (slash === -1) continue;
    const start = raw.slice(Math.max(0, slash - 5), slash) === 'file:' ? slash - 5 : slash;
    const match = FRAME_PATTERN.exec(raw.slice(start));
    if (match === null) continue;
    const [, location, line, column] = match;
    if (location === undefined || line === undefined || column === undefined) continue;
    const withoutQuery = location.split('?')[0]!;
    let file: string;
    try {
      file = withoutQuery.startsWith('file:') ? fileURLToPath(withoutQuery) : withoutQuery;
    } catch {
      continue;
    }
    if (projectRelativePath(projectRoot, file) === undefined) continue;
    if (file.includes(`${path.sep}node_modules${path.sep}`)) continue;
    return { file, line: Number(line), column: Number(column) };
  }
  return undefined;
}

export function sourceLocation(stack: string | undefined, projectRoot: string | undefined): SourceLocation | undefined {
  const frame = userFrame(stack, projectRoot);
  if (frame === undefined || projectRoot === undefined) return undefined;
  const relative = projectRelativePath(projectRoot, frame.file);
  if (relative === undefined) return undefined;
  return { file: relative, line: Math.max(1, frame.line), column: Math.max(1, frame.column) };
}
