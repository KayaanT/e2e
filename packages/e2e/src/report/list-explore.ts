import path from 'node:path';
import type { ExploreBudgets, ExploreProgress, OpenedStep } from '../explore/progress.ts';
import type { SerializedError } from '@e2e-dev/core/lib/internal/errors';
import { collapseText } from '@e2e-dev/core/lib/internal/text';
import type { ReportExplore, ReportExploreFinding, ReportExploreStep } from '../report/build.ts';
import type { ArtifactRecord } from '../run/records.ts';
import { ENDED_TEXT, orderFindings, SEVERITY_WORDS, stepCountParts } from './explore-text.ts';
import type { StepEvent } from '@e2e-dev/core/lib/run/steps';
import {
  bounded,
  F_CHECK,
  F_CROSS,
  F_POINTER,
  fitColumns,
  formatTime,
  padTitle,
  rule,
  terminalColumns,
  terminalRows,
  visibleWidth,
  type Colors,
} from './format.ts';
import type { ShownEvent } from './list-model.ts';
import { eventLine } from './list-steps.ts';
import { WIDTH_MARGIN } from './live-window.ts';
import { FRAME_ROWS, padToScreen } from './running-tree.ts';
import { waitingRow } from './running-tree.ts';

const F_FINDING = '⚑';
const F_DOWN_RIGHT = '↳';
const ROW_INDENT = '   ';
const LIVE_INDENT = '       ';
const MAX_EVENTS = 6;
const CHROME_ROWS = 6;
const RESERVED_ROWS = 14;
const FINDING_TOOL_EVENT = 'tool:report_finding';
const DETAIL_LABEL_WIDTH = 8;
const DETAIL_INDENT = '    ';

const STATUS_WORDS: Record<ReportExploreStep['status'], string> = {
  passed: '',
  failed: 'failed',
  blocked: 'blocked',
  exhausted: 'ended at its limit',
};

interface FinishedStep {
  readonly step: ReportExploreStep;
  readonly actions: number;
  readonly findings: number;
}

interface OpenStep {
  readonly step: OpenedStep;
  actions: number;
  readonly findings: ReportExploreFinding[];
}

export class ExploreView {
  private readonly goal: string;
  private readonly budgets: ExploreBudgets;
  private readonly startedMs: number;
  private readonly steps: FinishedStep[] = [];
  private readonly findings: ReportExploreFinding[] = [];
  private open: OpenStep | undefined;
  private late: ReportExploreFinding[] = [];
  private planning: 'step' | 'closing' | undefined;
  private ended: ReportExplore['ended'] | undefined;
  private summary: string | undefined;
  private artifacts: readonly ArtifactRecord[] = [];
  private reservedRows = RESERVED_ROWS;

  constructor(
    private readonly pc: Colors,
    started: { readonly goal: string; readonly budgets: ExploreBudgets },
    now: () => number = Date.now,
  ) {
    this.goal = started.goal;
    this.budgets = started.budgets;
    this.startedMs = now();
  }

  progress(progress: ExploreProgress): void {
    switch (progress.phase) {
      case 'started':
        break;
      case 'planning':
        this.planning = progress.closing ? 'closing' : 'step';
        break;
      case 'step-started':
        this.planning = undefined;
        this.open = { step: progress.step, actions: 0, findings: [] };
        break;
      case 'step-finished': {
        const open = this.open;
        this.open = undefined;
        this.steps.push({ step: progress.step, actions: open?.actions ?? 0, findings: open?.findings.length ?? 0 });
        this.late = [];
        break;
      }
      case 'finding': {
        const { finding } = progress;
        this.findings.push(finding);
        if (this.open !== undefined && this.open.step.index === finding.step) {
          this.open.findings.push(finding);
          break;
        }
        const at = this.steps.findIndex((entry) => entry.step.index === finding.step);
        if (at === -1) break;
        this.steps[at] = { ...this.steps[at]!, findings: this.steps[at]!.findings + 1 };
        this.late.push(finding);
        break;
      }
      case 'finished':
        this.planning = undefined;
        this.ended = progress.ended;
        this.summary = progress.summary;
        break;
    }
  }

  get lastStep(): FinishedStep | undefined {
    return this.steps.at(-1);
  }

  action(event: StepEvent): void {
    if (this.open === undefined || event.kind !== 'engine' || event.name === FINDING_TOOL_EVENT) return;
    this.open.actions += 1;
  }

  result(artifacts: readonly ArtifactRecord[]): void {
    this.artifacts = artifacts;
  }

  isVerdict(error: SerializedError): boolean {
    return error.code === 'ASSERTION_FAILED' && this.issues.length > 0;
  }

  private verdictGlyph(): string {
    return this.ended === undefined || this.issues.length > 0 ? this.pc.red(F_CROSS) : this.pc.green(F_CHECK);
  }

  private get issues(): readonly ReportExploreFinding[] {
    return this.findings.filter((finding) => finding.kind === 'issue');
  }

  header(badge: string, verb: 'Exploring' | 'Explored', maxWidth?: number): string {
    const { pc } = this;
    const glyph = verb === 'Exploring' ? pc.yellow(F_POINTER) : this.verdictGlyph();
    const head = ` ${pc.bold(glyph)} ${badge} ${pc.bold(verb)}  `;
    const goal = collapseText(this.goal);
    return `${head}${maxWidth === undefined ? bounded(goal) : fitColumns(goal, Math.max(24, maxWidth - visibleWidth(head)))}`;
  }

  stepLines(finished: FinishedStep, indent = ROW_INDENT): string[] {
    const { pc } = this;
    const { step } = finished;
    const cross = step.status === 'failed' ? pc.red : pc.yellow;
    const glyph = step.status === 'passed' ? pc.green(F_CHECK) : cross(F_CROSS);
    const tail = [
      formatTime(step.durationMs),
      ...(finished.actions > 0 ? [`${finished.actions} action${finished.actions === 1 ? '' : 's'}`] : []),
      ...(finished.findings > 0 ? [`${finished.findings} finding${finished.findings === 1 ? '' : 's'}`] : []),
    ].join(' · ');
    const status = STATUS_WORDS[step.status];
    const lines = [
      `${indent}${glyph} ${pc.dim(String(step.index))}  ${bounded(step.title)} ${pc.dim(tail)}${status === '' ? '' : ` ${pc.yellow(status)}`}`,
    ];
    if (step.status !== 'passed' && step.summary !== undefined) {
      const room = terminalColumns() - WIDTH_MARGIN - indent.length - 5;
      lines.push(`${indent}     ${pc.dim(fitColumns(collapseText(step.summary), Math.max(24, room)))}`);
    }
    return lines;
  }

  findingLine(finding: ReportExploreFinding, indent = ROW_INDENT): string {
    const { pc } = this;
    const location = finding.path === undefined ? '' : pc.dim(` (${bounded(finding.path)})`);
    const step = this.late.includes(finding) ? pc.dim(` · step ${finding.step}`) : '';
    return `${indent}${this.severityColor(finding)(`${F_FINDING} ${this.grade(finding)}`)}  ${bounded(collapseText(finding.title))}${location}${step}`;
  }

  private grade(finding: ReportExploreFinding): string {
    return `${SEVERITY_WORDS[finding.severity]} ${finding.kind}`;
  }

  private severityColor(finding: ReportExploreFinding): (text: string) => string {
    const { pc } = this;
    if (finding.kind === 'warning') return (text) => pc.dim(pc.yellow(text));
    if (finding.severity >= 4) return (text) => pc.bold(pc.red(text));
    if (finding.severity === 3) return (text) => pc.bold(pc.yellow(text));
    return pc.yellow;
  }

  liveRows(badge: string, events: readonly ShownEvent[] | undefined, summary: readonly string[], now: number, room: number): string[] {
    const { pc } = this;
    const columns = terminalColumns() - WIDTH_MARGIN;
    const clock = pc.bold(pc.yellow(formatTime(Math.max(0, now - this.startedMs))));
    const lines = [`${this.header(badge, 'Exploring', columns - visibleWidth(clock) - 1)} ${clock}`];
    const capacity = terminalRows() - summary.length - CHROME_ROWS;
    let budget = capacity - 1;
    const current = this.currentRows(events, now, budget);
    budget -= current.length;
    const finished = this.steps.flatMap((step) => this.stepLines(step, LIVE_INDENT));
    if (budget > 0) {
      const folded = finished.length - budget + 1;
      lines.push(...(folded > 1 ? [`${LIVE_INDENT}${pc.dim(`… ${folded} earlier rows`)}`, ...finished.slice(folded)] : finished));
    }
    lines.push(...current);
    this.reservedRows = Math.min(capacity, Math.max(this.reservedRows, lines.length));
    padToScreen(lines, this.reservedRows, room - FRAME_ROWS - summary.length);
    return ['', ...lines, '', ...summary, ''];
  }

  private currentRows(events: readonly ShownEvent[] | undefined, now: number, budget: number): string[] {
    const { pc } = this;
    if (this.ended !== undefined || budget < 1) return [];
    if (this.open === undefined) {
      if (this.planning === undefined) return [];
      const what = this.planning === 'closing' ? 'the closing assessment' : `step ${this.steps.length + 1} of ${this.budgets.maxSteps}`;
      return [
        `${LIVE_INDENT}${pc.dim(`${F_DOWN_RIGHT} planning ${what}`)}`,
        ...this.late.map((finding) => `${LIVE_INDENT}  ${this.findingLine(finding, '')}`),
        `${LIVE_INDENT}  ${waitingRow(pc, now, 'Thinking')}`,
      ].slice(0, budget);
    }
    const { step } = this.open;
    const rows = [`${LIVE_INDENT}${pc.dim(`${F_DOWN_RIGHT} ${step.index}  `)}${bounded(step.title)} ${pc.dim(`(step ${step.index} of ${this.budgets.maxSteps})`)}`];
    const timeline = this.timeline(events ?? []);
    const shown = Math.min(MAX_EVENTS, Math.max(0, budget - 2));
    const overflow = timeline.length - shown;
    if (overflow > 0) rows.push(`${LIVE_INDENT}  ${pc.dim(`… ${overflow} earlier call${overflow === 1 ? '' : 's'}`)}`);
    for (const row of overflow > 0 ? timeline.slice(overflow) : timeline) rows.push(`${LIVE_INDENT}  ${row}`);
    rows.push(`${LIVE_INDENT}  ${waitingRow(pc, now, 'Thinking')}`);
    return rows.slice(0, budget);
  }

  private timeline(events: readonly ShownEvent[]): string[] {
    const maxWidth = terminalColumns() - WIDTH_MARGIN - LIVE_INDENT.length - 2;
    const rows = [
      ...events
        .filter((event) => event.name !== FINDING_TOOL_EVENT)
        .map((event) => ({ at: event.startedAt, row: eventLine(this.pc, event, { maxWidth }) })),
      ...[...this.late, ...(this.open?.findings ?? [])].map((finding) => ({ at: finding.reportedAt, row: this.findingLine(finding, '') })),
    ];
    return rows.toSorted((a, b) => {
      if (a.at === b.at) return 0;
      return a.at < b.at ? -1 : 1;
    }).map((entry) => entry.row);
  }

  summaryRows(): string[] {
    const { pc } = this;
    const issues = this.issues.length;
    const warnings = this.findings.length - issues;
    const findings =
      this.findings.length === 0
        ? pc.dim('none')
        : [
            ...(issues > 0 ? [pc.bold(pc.red(`${issues} issue${issues === 1 ? '' : 's'}`))] : []),
            ...(warnings > 0 ? [pc.yellow(`${warnings} warning${warnings === 1 ? '' : 's'}`)] : []),
          ].join(pc.dim(' | '));
    const done = this.steps.length;
    const steps: string[] = [];
    if (this.ended === undefined) {
      steps.push(`${done} done of ${this.budgets.maxSteps}`);
      if (this.open !== undefined) steps.push(`step ${this.open.step.index} running`);
      else if (this.planning === 'closing') steps.push('closing');
      else if (this.planning === 'step') steps.push('planning');
    } else {
      steps.push(`${done} of ${this.budgets.maxSteps}`, ...this.outcomeParts(), pc.dim(ENDED_TEXT[this.ended]));
    }
    return [padTitle(pc, 'Findings') + findings, padTitle(pc, 'Steps') + steps.join(pc.dim(' · '))];
  }

  private outcomeParts(): string[] {
    const { pc } = this;
    const color = { passed: pc.green, failed: pc.red, exhausted: pc.yellow, blocked: pc.yellow } as const;
    return stepCountParts(this.steps.map(({ step }) => step)).map((part) => color[part.status](part.text));
  }

  record(badge: string, withSteps: boolean): string[] {
    const { pc } = this;
    const lines = withSteps ? ['', this.header(badge, 'Explored'), ...this.steps.flatMap((step) => this.stepLines(step))] : [];
    if (this.steps.length === 0 && this.ended !== 'skipped') lines.push(`${ROW_INDENT}${pc.dim('no step ran')}`);
    lines.push(`${ROW_INDENT}${pc.dim(`ended: ${ENDED_TEXT[this.ended ?? 'aborted']}`)}`);
    return lines;
  }

  findingsSection(displayPath: (target: string) => string, artifactsRoot: string | undefined): string[] {
    const { pc } = this;
    if (this.findings.length === 0) return [];
    const issues = this.issues.length;
    const lines = ['', this.banner(`Findings ${this.findings.length}`, issues > 0 ? pc.red : pc.yellow), ''];
    const ordered = orderFindings(this.findings);
    const columns = terminalColumns();
    ordered.forEach((finding, position) => {
      const number = `${String(position + 1).padStart(2)}. `;
      const grade = this.grade(finding);
      lines.push(`${number}${this.severityColor(finding)(grade.padEnd(16))} ${pc.bold(bounded(collapseText(finding.title)))}`);
      const where = [
        ...(finding.path === undefined ? [] : [bounded(finding.path)]),
        ...(finding.step === undefined ? [] : [`step ${finding.step}`]),
      ];
      if (where.length > 0) lines.push(`${DETAIL_INDENT}${pc.dim(where.join(' · '))}`);
      lines.push(...this.detail('expected', finding.expected, columns));
      lines.push(...this.detail('actual', finding.actual, columns));
      finding.reproduction.forEach((action, index) => {
        lines.push(...this.detail(index === 0 ? 'steps' : '', `${index + 1}. ${action}`, columns));
      });
      const screenshot = this.screenshot(finding, displayPath, artifactsRoot);
      if (screenshot !== undefined) lines.push(`${DETAIL_INDENT}${pc.dim('evidence'.padEnd(DETAIL_LABEL_WIDTH))}  ${pc.cyan(screenshot)}`);
      lines.push('');
    });
    return lines;
  }

  private screenshot(
    finding: ReportExploreFinding,
    displayPath: (target: string) => string,
    artifactsRoot: string | undefined,
  ): string | undefined {
    if (finding.artifactId === undefined) return undefined;
    const artifact = this.artifacts.find((entry) => entry.id === finding.artifactId);
    if (artifact?.path === undefined) return undefined;
    return displayPath(artifactsRoot === undefined ? artifact.path : path.join(artifactsRoot, artifact.path));
  }

  private detail(label: string, text: string, columns: number): string[] {
    const { pc } = this;
    const gutter = `${DETAIL_INDENT}${label.padEnd(DETAIL_LABEL_WIDTH)}  `;
    const blank = ' '.repeat(gutter.length);
    return wrap(collapseText(bounded(text)), Math.max(24, columns - gutter.length)).map(
      (line, index) => `${index === 0 ? `${DETAIL_INDENT}${pc.dim(label.padEnd(DETAIL_LABEL_WIDTH))}  ` : blank}${line}`,
    );
  }

  assessment(): string[] {
    const { pc } = this;
    if (this.summary === undefined) return [];
    const width = Math.max(24, terminalColumns() - ROW_INDENT.length - WIDTH_MARGIN);
    return [` ${pc.bold('Assessment')}`, ...wrap(bounded(this.summary), width).map((line) => `${ROW_INDENT}${line}`)];
  }

  private banner(message: string, color: (text: string) => string): string {
    const { pc } = this;
    const label = pc.bold(pc.inverse(` ${message} `));
    const { before, after } = rule(label, 'center');
    return `${color(before)}${color(label)}${color(after)}`;
  }
}

function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter((part) => part !== '')) {
      if (line === '') {line = word;}
      else if (visibleWidth(line) + 1 + visibleWidth(word) <= width) {line = `${line} ${word}`;}
      else {
        lines.push(line);
        line = word;
      }
    }
    if (line !== '') lines.push(line);
  }
  return lines;
}
