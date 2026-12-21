export const MAX_TOOL_OUTPUT_LINES = 400;

export const MAX_TOOL_OUTPUT_BYTES = 16 * 1024;

export interface BoundToolOutput {
  readonly text: string;
  readonly truncated: boolean;
  readonly by?: 'lines' | 'bytes';
  readonly totalLines: number;
  readonly totalBytes: number;
}

const NOTICE_RESERVE_BYTES = 256;
const NOTICE_RESERVE_LINES = 1;

export function boundToolOutput(text: string, limits = { maxLines: MAX_TOOL_OUTPUT_LINES, maxBytes: MAX_TOOL_OUTPUT_BYTES }): BoundToolOutput {
  const totalBytes = Buffer.byteLength(text, 'utf8');
  const lines = text.split('\n');
  const totalLines = lines.length;
  if (totalLines <= limits.maxLines && totalBytes <= limits.maxBytes) {
    return { text, truncated: false, totalLines, totalBytes };
  }
  const lineBudget = Math.max(1, limits.maxLines - NOTICE_RESERVE_LINES);
  const byteBudget = Math.max(64, limits.maxBytes - NOTICE_RESERVE_BYTES);
  const kept: string[] = [];
  let bytes = 0;
  let by: 'lines' | 'bytes' = 'lines';
  for (const line of lines) {
    if (kept.length >= lineBudget) break;
    const lineBytes = Buffer.byteLength(line, 'utf8') + (kept.length === 0 ? 0 : 1);
    if (bytes + lineBytes > byteBudget) {
      by = 'bytes';
      break;
    }
    kept.push(line);
    bytes += lineBytes;
  }
  if (kept.length === 0) {
    const head = Buffer.from(text, 'utf8').subarray(0, byteBudget).toString('utf8').replace(/�+$/u, '');
    kept.push(head);
    bytes = Buffer.byteLength(head, 'utf8');
  }
  const notice = `[tool output truncated: showing ${String(kept.length)} of ${String(totalLines)} lines, ${formatBytes(bytes)} of ${formatBytes(totalBytes)}; the ${by} limit was reached. Ask for a narrower result if you need the rest.]`;
  return { text: `${kept.join('\n')}\n${notice}`, truncated: true, by, totalLines, totalBytes };
}

export function boundToolResult(result: unknown): unknown {
  if (typeof result === 'string') return boundToolOutput(result).text;
  const json = JSON.stringify(result);
  if (json === undefined || Buffer.byteLength(json, 'utf8') <= MAX_TOOL_OUTPUT_BYTES) return result;
  return boundToolOutput(json).text;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}
