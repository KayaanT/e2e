import { bounded, F_POINTER, fitColumns, formatTime, terminalColumns, terminalRows, withActor, type Colors } from './format.ts';
import { currentStep, type CurrentStep, type FileGroup, type PausedTest, type RunningTest, type SetupInFlight } from './list-model.ts';
import { eventLine, heldStepRows, quotedLabel, stepLine } from './list-steps.ts';
import { REPAINT_INTERVAL_MS, WIDTH_MARGIN } from './live-window.ts';

type RunningTreeOptions = {
  readonly setup?: SetupInFlight | undefined;
  readonly paused?: PausedTest | undefined;
  readonly footer?: readonly string[];
};

const F_DOWN_RIGHT = '↳';
const F_TREE_MIDDLE = '├──';
const F_TREE_END = '└──';
const SPINNER_FRAMES = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
const SPINNER_HOLD_FRAMES = 2;
const SHIMMER_REST_FRAMES = 6;

const DETAIL_INDENT = '       ';
const CHROME_ROWS = 6;
export const FRAME_ROWS = 3;
const RESERVED_ROWS = 14;
const MAX_EVENTS = 6;

function shimmer(pc: Colors, word: string, frame: number): string {
  const chars = [...word];
  const head = frame % (chars.length + SHIMMER_REST_FRAMES);
  return chars
    .map((char, index) => {
      const distance = Math.abs(index - head);
      if (distance === 0) return pc.bold(pc.white(char));
      if (distance === 1) return pc.white(char);
      return pc.dim(char);
    })
    .join('');
}

export function padToScreen(lines: string[], reserved: number, fill: number): void {
  const height = Math.max(reserved, fill);
  while (lines.length < height) lines.push('');
}

function foldMarker(pc: Colors, count: number, noun: string): string {
  return pc.dim(`… ${count} earlier ${noun}${count === 1 ? '' : 's'}`);
}

export class RunningTree {
  private reservedRows = RESERVED_ROWS;

  constructor(
    private readonly pc: Colors,
    private readonly badge: (target: string) => string,
  ) {}

  render(
    running: readonly RunningTest[],
    summary: readonly string[],
    now: number,
    room: number,
    { setup, paused, footer = [] }: RunningTreeOptions = {},
  ): string[] {
    const { pc } = this;
    const active = new Map<FileGroup, RunningTest[]>();
    for (const test of running.toSorted((a, b) => Number(b === paused?.test) - Number(a === paused?.test))) {
      const tests = active.get(test.group);
      if (tests === undefined) active.set(test.group, [test]);
      else tests.push(test);
    }
    const capacity = Math.max(0, terminalRows() - summary.length - CHROME_ROWS - footer.length);
    let budget = capacity;
    const columns = terminalColumns() - WIDTH_MARGIN;
    const promptRows = paused?.event.steps.length ?? 0;
    const perTest = Math.max(
      0,
      Math.floor((budget - promptRows - active.size - running.length) / Math.max(1, running.length)),
    );
    const lines: string[] = [];
    let hidden = 0;
    if (setup !== undefined && budget > 0) {
      lines.push(
        `${pc.bold(pc.yellow(` ${F_POINTER} `))}${pc.dim(setup.verb)} ${setup.subject} ${this.clock(now - setup.startedMs)}`,
      );
      budget -= 1;
    }
    for (const [group, tests] of active) {
      if (budget < 2) {
        hidden += tests.length;
        continue;
      }
      const progress = pc.dim(` ${group.lines.length}/${group.planned ?? '?'}`);
      lines.push(
        `${pc.bold(pc.yellow(` ${F_POINTER} `))}${this.badge(group.target)} ${bounded(group.file)}${progress}`,
      );
      budget -= 1;
      tests.forEach((test, index) => {
        if (budget < 1) {
          hidden += 1;
          return;
        }
        const glyph = index === tests.length - 1 ? F_TREE_END : F_TREE_MIDDLE;
        const held = paused?.test === test ? paused : undefined;
        if (held === undefined) {
          lines.push(`${pc.bold(pc.yellow(`   ${glyph} `))}${test.title} ${this.clock(now - test.startedMs)}`);
        } else {
          const { attachId } = held.event;
          const id = `(${attachId})`;
          const prefix = `   ${glyph} `;
          const titleWidth = columns - prefix.length - id.length - 1;
          const title = fitColumns(test.title, titleWidth);

          lines.push(`${pc.bold(pc.yellow(prefix))}${title} ${pc.bold(pc.cyan(id))}`);
        }
        budget -= 1;
        const rows = held === undefined ? perTest : perTest + promptRows;
        const detail = this.detailRows(test, Math.min(MAX_EVENTS, rows), Math.min(rows, budget), now, held);
        lines.push(...detail);
        budget -= detail.length;
      });
    }
    if (hidden > 0) lines.push(pc.dim(`   … ${hidden} more running`));
    this.reservedRows = Math.min(capacity, Math.max(this.reservedRows, lines.length));
    padToScreen(lines, this.reservedRows, room - FRAME_ROWS - summary.length - footer.length);
    return ['', ...lines, '', ...summary, '', ...footer];
  }

  private clock(elapsedMs: number): string {
    return this.pc.bold(this.pc.yellow(formatTime(Math.max(0, elapsedMs))));
  }

  private detailRows(test: RunningTest, maxEvents: number, budget: number, now: number, held: PausedTest | undefined): string[] {
    const maxWidth = terminalColumns() - WIDTH_MARGIN - DETAIL_INDENT.length;
    const prompt = held === undefined ? [] : heldStepRows(this.pc, held.event, maxWidth).slice(0, budget);
    const current = [...this.stepRows(test, maxEvents, budget - prompt.length, now), ...prompt];
    const room = budget - current.length;
    const rendered = (test.ran ?? test.steps).map((step) => stepLine(this.pc, step, { maxWidth, depth: step.groups.length }));
    let finished: string[] = [];
    if (room > 0) {
      const folded = rendered.length - room + 1;
      finished = folded > 1 ? [foldMarker(this.pc, folded, 'step'), ...rendered.slice(folded)] : rendered;
    }
    return [...finished, ...current].map((row) => `${DETAIL_INDENT}${row}`);
  }

  private stepRows(test: RunningTest, maxEvents: number, budget: number, now: number): string[] {
    const { pc } = this;
    const current = currentStep(test);
    if (current === undefined) return [];
    const rows = [pc.dim(`${F_DOWN_RIGHT} ${withActor(current.actor, current.api)} ${quotedLabel(current.label)}`)];
    if (current.kind !== 'agent') return rows.slice(0, budget);
    const overflow = current.events.length - maxEvents;
    if (overflow > 0) rows.push(`  ${foldMarker(pc, overflow, 'call')}`);
    const maxWidth = terminalColumns() - WIDTH_MARGIN - DETAIL_INDENT.length - 2;
    for (const event of overflow > 0 ? current.events.slice(overflow) : current.events) {
      rows.push(`  ${eventLine(pc, event, { maxWidth })}`);
    }
    rows.push(`  ${waitingRow(pc, now, waitingWord(current))}`);
    return rows.slice(0, budget);
  }

}

function waitingWord(current: Pick<CurrentStep, 'replaying' | 'activity'>): string {
  if (current.replaying) return 'Replaying';
  if (current.activity === 'observe') return 'Observing';
  if (current.activity === 'action') return 'Acting';
  return 'Thinking';
}

export function waitingRow(pc: Colors, now: number, word: string): string {
  const frame = Math.floor(now / REPAINT_INTERVAL_MS);
  const spinner = pc.cyan(SPINNER_FRAMES[Math.floor(frame / SPINNER_HOLD_FRAMES) % SPINNER_FRAMES.length]);
  return `${spinner} ${shimmer(pc, word, frame)}`;
}
