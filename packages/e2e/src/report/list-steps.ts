import type { StepPrompt } from '../run/step-hold.ts';
import type { PausedStep, RunEventOf } from '../run/events.ts';
import type { StepRecord } from '@e2e-dev/core/lib/run/steps';
import { missesEveryRun } from '@e2e-dev/core/lib/cache/decide';
import { modelLabel } from '@e2e-dev/core/lib/config/agent';
import { sanitizeText, truncateUtf8 } from '@e2e-dev/core/lib/internal/errors';
import { collapseText } from '@e2e-dev/core/lib/internal/text';
import {
  bounded,
  F_CHECK,
  F_CROSS,
  fitColumns,
  formatTime,
  formatTokens,
  terminalColumns,
  visibleWidth,
  withActor,
  type Colors,
} from './format.ts';
import type { ConfiguredModel, ListedStep, ReplayNotice, ShownEvent, StepOutcome } from './list-model.ts';

const MAX_STEP_LABEL_COLUMNS = 72;
const MAX_RECORDED_MODEL_COLUMNS = 120;
const MIN_STEP_LABEL_COLUMNS = 24;
const LABEL_CHROME = 3;
const F_MODEL = '•';
const F_TOOL = '›';
const F_INPUT = '↑';
const F_OUTPUT = '↓';
const REASONING_SEPARATOR_WIDTH = 3;
const MIN_REASONING_COLUMNS = 24;

export function fitLabel(label: string, maxColumns = MAX_STEP_LABEL_COLUMNS): string {
  return fitColumns(collapseText(label), Math.min(MAX_STEP_LABEL_COLUMNS, Math.max(MIN_STEP_LABEL_COLUMNS, maxColumns)));
}

export function quotedLabel(label: string, maxColumns?: number): string {
  return `"${fitLabel(label, maxColumns)}"`;
}

export interface StepLineOptions {
  readonly context?: string;
  readonly maxWidth?: number;
  readonly depth?: number;
}

const F_RUNNING = '◌';
const DEPTH_INDENT = '  ';

function missNotice(pc: Colors, outcome: StepOutcome): string {
  const { cache } = outcome;
  return missesEveryRun(cache) ? `${pc.dim(' · ')}${pc.yellow(`not replayed: ${cache.reason}`)}` : '';
}

function stepGlyph(pc: Colors, outcome: StepOutcome | undefined): string {
  if (outcome === undefined) return pc.dim(F_RUNNING);
  return outcome.status === 'passed' ? pc.green(F_CHECK) : pc.red(F_CROSS);
}

export function stepLine(pc: Colors, step: Pick<ListedStep, 'api' | 'label' | 'kind' | 'actor' | 'outcome'>, options: StepLineOptions = {}): string {
  const { outcome } = step;
  const glyph = stepGlyph(pc, outcome);
  const titled = step.kind === 'step';
  const call = titled ? '' : `${pc.dim(withActor(step.actor, step.api))} `;
  const head = `${DEPTH_INDENT.repeat(options.depth ?? 0)}${glyph} ${options.context ?? ''}${call}`;
  const chrome = titled ? LABEL_CHROME - 2 : LABEL_CHROME;
  const roomBeside = (tail: string): number | undefined =>
    options.maxWidth === undefined ? undefined : options.maxWidth - visibleWidth(head) - visibleWidth(tail) - chrome;
  let tail = '';
  if (outcome !== undefined) {
    const calls = outcome.modelCalls > 0 ? ` · ${outcome.modelCalls} model call${outcome.modelCalls === 1 ? '' : 's'}` : '';
    const notice = missNotice(pc, outcome);
    const status = outcome.status === 'passed' ? '' : pc.dim(` ${outcome.status}`);
    const tailOf = (shownCalls: string): string => `${pc.dim(`${formatTime(outcome.durationMs)}${shownCalls}`)}${notice}${status}`;
    tail = tailOf(calls);
    if (notice !== '' && (roomBeside(tail) ?? MIN_STEP_LABEL_COLUMNS) < MIN_STEP_LABEL_COLUMNS) tail = tailOf('');
  }
  const room = roomBeside(tail);
  return `${head}${titled ? fitLabel(step.label, room) : quotedLabel(step.label, room)}${tail === '' ? '' : ` ${tail}`}`;
}

type Paused = RunEventOf<'paused'>;

function promptSource(step: Pick<PausedStep, 'source'>): string {
  const { source } = step;
  return source === undefined ? '' : `${bounded(source.file)}:${source.line}`;
}

function heldCall(step: Pick<PausedStep, 'api' | 'label' | 'source'>, pause: boolean): string {
  const source = promptSource(step);
  const call = pause ? `${step.api}()` : `${step.api} ${quotedLabel(step.label)}`;
  return source === '' ? call : `${call} (${source})`;
}

export function heldStepRows(pc: Colors, paused: Paused, maxWidth: number): string[] {
  return paused.steps.map((step) => {
    const source = promptSource(step);
    const tail = source === '' ? '' : `  ${pc.dim(source)}`;

    if (paused.reason === 'pause') {
      return `${pc.bold(pc.cyan('⏸ paused'))}  ${pc.dim(`${step.api}()`)}${tail}`;
    }

    const head = `${pc.bold(pc.cyan(`⏸ step ${step.number}`))}  ${pc.dim(step.api)} `;
    const room = maxWidth - visibleWidth(head) - visibleWidth(tail) - LABEL_CHROME;
    return `${head}${quotedLabel(step.label, room)}${tail}`;
  });
}

const KEYS_ON_ONE_ROW = 3;

export function stepPromptRows(pc: Colors, paused: Paused): string[] {
  const label = paused.steps.length === 1 ? 'step' : 'steps';
  const at = paused.reason === 'pause' ? 'screen.pause()' : `${label} ${paused.steps.map(({ number }) => number).join(', ')}`;
  const keys = paused.keys.map(({ key, does }) => `${pc.dim('press')} ${pc.bold(key)} ${pc.dim(`to ${does}`)}`);
  const rows = keys.length > KEYS_ON_ONE_ROW ? keys : [keys.join(`${pc.dim(',')} `)];
  return [pc.dim(`Paused (${paused.attachId}) at ${at}`), ...rows.map((line) => `  ${line}`)];
}

function pausedLine(paused: Paused): string {
  const pause = paused.reason === 'pause';
  const numbers = paused.steps.map(({ number }) => number).join(', ');
  const steps = paused.steps.map((step) => heldCall(step, pause));
  const keys = paused.keys.map(({ key, does }) => `${key} to ${does}`).join(', ');
  const at = pause ? 'in' : `at ${paused.steps.length === 1 ? 'step' : 'steps'} ${numbers} of`;
  return `paused (${paused.attachId}) ${at} ${bounded(paused.titlePath.join(' › '))} [${bounded(paused.target)}]: ` +
    `${steps.join('; ')} · press ${keys}`;
}

export function pauseLinePrinter(write: (line: string) => void): (paused: Paused | undefined) => void {
  let printed: string | undefined;
  return (paused) => {
    const line = paused === undefined || paused.keys.length === 0 ? undefined : pausedLine(paused);
    if (line !== undefined && line !== printed) write(line);
    printed = line;
  };
}

export function stepPromptText(prompt: StepPrompt, screen: string | undefined): string {
  const [first] = prompt.steps;
  const pause = first.step.kind === 'pause';
  const numbers = prompt.steps.map(({ number }) => number).join(', ');
  const at = pause ? 'in' : `before ${prompt.steps.length === 1 ? 'step' : 'steps'} ${numbers} of`;
  const lines = [`Paused (${first.step.attachId}) ${at} ${bounded(first.step.title)} [${bounded(first.step.target)}]:`];
  for (const { step } of prompt.steps) {
    lines.push(`  ${heldCall(step, pause)}`);
  }
  if (screen === undefined) lines.push('Screen: could not be read.');
  else lines.push('Screen:', ...screen.split('\n').map((line) => `  ${bounded(line)}`));

  const next = pause ? 'to resume the test' : `to run ${prompt.steps.length === 1 ? 'it' : 'them'}`;
  let rest = '';

  if (prompt.holdSteps) {
    rest = pause ? 'e2e run --step rest to resume it without holding any more steps, ' : 'e2e run --step rest to run the rest, ';
  }

  lines.push(`Next: e2e run --step next ${next}, ${rest}or e2e run --step stop to end the run.`);
  return `${lines.join('\n')}\n`;
}

export function replayNotices(attempts: readonly (readonly StepRecord[])[], configured: ConfiguredModel | undefined): ReplayNotice[] {
  if (configured === undefined) return [];
  const notices = new Map<string, ReplayNotice>();
  for (const steps of attempts) {
    for (const step of steps) {
      if (step.agent !== undefined && step.agent !== configured.agent) continue;
      const source = step.cache?.recordedBy;
      if (source === undefined || step.cache?.replayedActions === 0) continue;
      const label = modelLabel({ provider: source.provider, id: source.model });
      if (label === configured.label) continue;
      const key = JSON.stringify([step.cache?.entry ?? [step.index, step.api, step.label], source.provider, source.model]);
      notices.set(key, { api: step.api, label: step.label, source });
    }
  }
  return [...notices.values()];
}

export function replayLine(pc: Colors, notice: ReplayNotice): string {
  const label = modelLabel({ provider: notice.source.provider, id: notice.source.model });
  return `${pc.dim(notice.api)} ${quotedLabel(notice.label)} ${pc.dim(`replayed · recorded with ${fitColumns(collapseText(label), MAX_RECORDED_MODEL_COLUMNS)}`)}`;
}

function tokenSplit(event: ShownEvent): string {
  if (event.inputTokens !== undefined && event.outputTokens !== undefined) {
    return ` (${F_INPUT}${formatTokens(event.inputTokens)} ${F_OUTPUT}${formatTokens(event.outputTokens)})`;
  }
  return event.count !== undefined && event.count > 0 ? ` (${formatTokens(event.count)} tokens)` : '';
}

export function eventLine(pc: Colors, event: ShownEvent, options: { maxWidth?: number } = {}): string {
  if (event.kind === 'model') {
    const head = `${F_MODEL} Thinking (${formatTime(event.durationMs)})${tokenSplit(event)}`;
    const reasoning = reasoningExcerpt(event.reasoning, visibleWidth(head), options.maxWidth);
    return pc.dim(reasoning === undefined ? head : `${head} · ${reasoning}`);
  }
  const name = sanitizeText(event.name ?? 'engine').replace(/^tool:/, '');
  const act = event.detail === undefined ? name : sanitizeText(collapseText(event.detail));
  const failed = event.status === 'passed' ? '' : ` ${pc.red(F_CROSS)}`;
  return `${pc.dim(`${F_TOOL} ${truncateUtf8(act, 60)} (${formatTime(event.durationMs)})`)}${failed}`;
}

function reasoningExcerpt(reasoning: string | undefined, headWidth: number, maxWidth?: number): string | undefined {
  if (reasoning === undefined) return undefined;
  const room = (maxWidth ?? terminalColumns()) - headWidth - REASONING_SEPARATOR_WIDTH;
  if (room < MIN_REASONING_COLUMNS) return undefined;
  return fitColumns(collapseText(reasoning), room);
}
