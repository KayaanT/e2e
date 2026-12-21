import { setTimeout as sleep } from 'node:timers/promises';
import { envFlag } from '@e2e-dev/core/lib/internal/env';

const ESC = '\u001b';
const SYNC_START = `${ESC}[?2026h`;
const SYNC_END = `${ESC}[?2026l`;
const HIDE_CURSOR = `${ESC}[?25l`;
const SHOW_CURSOR = `${ESC}[?25h`;

const BARS: readonly string[] = [
  '...................###########....................',
  '...##########.....####.....#####.....##########...',
  '.####......####...........####.....####......####.',
  '#################......####......#################',
  '.####..............#####..........####............',
  '...##########.....##############.....##########...',
];

const WORDMARK_WIDTH = BARS[0]!.length;

const LOGO: readonly string[] = BARS.map((bar) => bar.replaceAll('#', '█').replaceAll('.', ' ').trimEnd());

const WORDMARK_ROWS = LOGO.length;

const FRAME_MS = 16;
const SHADES = [' ', '░', '▒', '▓', '█'] as const;
const ROW_MS = 360;
const ROW_STAGGER_MS = 40;
const DURATION_MS = ROW_MS + ROW_STAGGER_MS * (WORDMARK_ROWS - 1);

export interface WordmarkStream {
  readonly isTTY?: boolean | undefined;
  readonly columns?: number | undefined;
  readonly rows?: number | undefined;
  write(text: string): unknown;
}

function frame(elapsed: number): readonly string[] {
  return LOGO.map((text, row) => {
    const progress = Math.min(1, Math.max(0, (elapsed - row * ROW_STAGGER_MS) / ROW_MS));
    const shade = SHADES[Math.min(SHADES.length - 1, Math.floor((1 - (1 - progress) ** 3) * SHADES.length))]!;
    return shade === ' ' ? '' : text.replaceAll('█', shade);
  });
}

function rest(): readonly string[] {
  return LOGO;
}

function fits(stream: WordmarkStream): boolean {
  return stream.isTTY === true && (stream.columns || 80) >= WORDMARK_WIDTH + 2;
}

function animates(stream: WordmarkStream, env: NodeJS.ProcessEnv): boolean {
  return !envFlag(env, 'CI') && env.TERM !== 'dumb' && (stream.rows || 24) > WORDMARK_ROWS;
}

export function wordmarkBanner(stream: WordmarkStream, paint?: (row: string, index: number) => string): string {
  if (!fits(stream)) return '';
  return `${rest().map((row, index) => (paint === undefined ? row : paint(row, index))).join('\n')}\n`;
}

export interface PlayWordmarkOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly motion?: boolean;
}

export async function playWordmark(stream: WordmarkStream, options: PlayWordmarkOptions = {}): Promise<void> {
  if (!fits(stream)) return;
  if (options.motion === false || !animates(stream, options.env ?? process.env)) {
    stream.write(`${rest().join('\n')}\n\n`);
    return;
  }
  let rows = 0;
  const paint = (lines: readonly string[]): void => {
    let payload = SYNC_START;
    if (rows > 0) payload += `${ESC}[${rows}A${ESC}[0J`;
    for (const line of lines) payload += `${line}\n`;
    rows = lines.length;
    stream.write(`${payload}${SYNC_END}`);
  };
  const interrupted = (): void => {
    stream.write(SHOW_CURSOR);
    process.exit(130);
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  stream.write(HIDE_CURSOR);
  try {
    const started = performance.now();
    for (let elapsed = 0; elapsed < DURATION_MS; elapsed = performance.now() - started) {
      paint(frame(elapsed));
      await sleep(FRAME_MS);
    }
    paint([...rest(), '']);
  } finally {
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
    stream.write(SHOW_CURSOR);
  }
}
