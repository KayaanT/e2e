import { readFileSync } from 'node:fs';
import { userFrame, type StackFrame } from '@e2e-dev/core/lib/internal/source';
import { processSecrets } from '@e2e-dev/core/lib/run/secrecy';
import { bounded, fitColumns, terminalColumns, visibleWidth, type Colors } from './format.ts';

export { userFrame, type StackFrame };

const FRAME_RANGE = 2;
const MAX_FRAME_LINE_CHARS = 200;

export function codeFrame(frame: StackFrame, pc: Colors, maxChars = Math.max(20, terminalColumns() - 10)): string[] {
  let source: string;
  try {
    source = readFileSync(frame.file, 'utf8');
  } catch {
    return [];
  }
  const lines = source.split(/\r?\n/);
  const index = frame.line - 1;
  if (index < 0 || index >= lines.length) return [];
  const start = Math.max(0, index - FRAME_RANGE);
  const end = Math.min(lines.length - 1, index + FRAME_RANGE);
  const gutter = (no: number | '' = ''): string => pc.gray(`${String(no).padStart(3)}|`);
  const rows: string[] = [];
  for (let i = start; i <= end; i += 1) {
    const line = lines[i] ?? '';
    const redacted = processSecrets.redact(line);
    const raw = bounded(redacted);
    if (raw.length > MAX_FRAME_LINE_CHARS) return [];
    const text = fitColumns(raw.trimEnd(), maxChars);
    rows.push(`${gutter(i + 1)}${text === '' ? '' : ` ${text}`}`);
    if (i === index) {
      const offset = Math.max(0, frame.column - 1);
      const prefix = processSecrets.redact(line.slice(0, offset));
      if (redacted !== line && redacted !== prefix + processSecrets.redact(line.slice(offset))) continue;
      const column = visibleWidth(bounded(prefix));
      const limit = text === raw.trimEnd() ? maxChars : visibleWidth(text) - 1;
      if (column < limit) {
        rows.push(`${gutter()}${' '.repeat(column + 1)}${pc.red('^')}`);
      }
    }
  }
  return rows;
}
