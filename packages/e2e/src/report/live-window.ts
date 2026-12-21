import { graphemes, terminalColumns, terminalRows, visibleWidth } from './format.ts';

const ESC = '\u001b';
export const REPAINT_INTERVAL_MS = 80;
export const WIDTH_MARGIN = 2;
const SYNC_START = `${ESC}[?2026h`;
const SYNC_END = `${ESC}[?2026l`;

export function clampToWidth(text: string, columns: number): string {
  text = text.replace(/\r\n?|\n/g, ' ');
  const max = Math.max(4, columns - WIDTH_MARGIN);
  let width = 0;
  let out = '';
  for (let i = 0; i < text.length; ) {
    if (text[i] === ESC) {
      const end = text.indexOf('m', i);
      if (end === -1) break;
      out += text.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    const next = text.indexOf(ESC, i);
    const run = text.slice(i, next === -1 ? text.length : next);
    for (const cluster of graphemes(run)) {
      if (width + cluster.columns > max) return `${out}${ESC}[0m…`;
      out += cluster.text;
      width += cluster.columns;
    }
    i += run.length;
  }
  return out;
}

function rowsOf(text: string, columns: number): number {
  let rows = 0;
  for (const line of text.split('\n')) rows += Math.max(1, Math.ceil(visibleWidth(line) / Math.max(1, columns)));
  return rows;
}

export class LiveWindow {
  private static readonly running = new Set<LiveWindow>();
  private static suspended = false;

  static suspend(): () => void {
    for (const window of LiveWindow.running) {
      window.erase();
    }

    LiveWindow.suspended = true;
    return () => {
      LiveWindow.suspended = false;
      for (const window of LiveWindow.running) {
        window.redraw();
      }
    };
  }

  private rows = 0;
  private above = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly raw: ((text: string) => void) | undefined,
    private readonly getWindow: (room: number) => readonly string[],
  ) {}

  logged(line: string): void {
    if (this.raw === undefined) return;
    this.above += rowsOf(line, terminalColumns());
  }

  private room(): number {
    return Math.max(0, terminalRows() - 1 - this.above);
  }

  start(): void {
    if (this.raw === undefined || LiveWindow.running.has(this)) return;
    LiveWindow.running.add(this);
    this.timer = setInterval(() => this.redraw(), REPAINT_INTERVAL_MS);
    this.timer.unref();
    this.redraw();
  }

  erase(): void {
    if (this.raw === undefined || this.rows === 0) return;
    this.raw(`${ESC}[${this.rows}A${ESC}[0J`);
    this.rows = 0;
  }

  redraw(): void {
    if (this.raw === undefined || !LiveWindow.running.has(this) || LiveWindow.suspended) return;
    const columns = terminalColumns();
    const all = this.getWindow(this.room());
    const maxRows = terminalRows() - 1;
    const lines = all.length > maxRows ? all.slice(all.length - maxRows) : all;
    this.above = Math.min(this.above, maxRows - lines.length);
    let payload = SYNC_START;
    if (this.rows > 0) payload += `${ESC}[${this.rows}A${ESC}[0J`;
    for (const line of lines) payload += `${clampToWidth(line, columns)}\n`;
    payload += SYNC_END;
    this.rows = lines.length;
    this.raw(payload);
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    LiveWindow.running.delete(this);
    this.erase();
  }
}
