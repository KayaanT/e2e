import { sanitizeText, truncateUtf8 } from '../internal/errors.ts';
import type { StepRecord } from '../run/steps.ts';
import { recordedVerdictOf } from './step-cache.ts';

export const MAX_HANDOFF_BYTES = 700;

const MAX_LABEL_BYTES = 256;

const MAX_PRIOR_STEP_FIELD_BYTES = 8_192;

export interface PriorStep {
  readonly api: string;
  readonly label: string;
  readonly status: StepRecord['status'];
  readonly explanation?: string;
  readonly replayed: boolean;
}

export function projectPriorSteps(records: readonly StepRecord[]): PriorStep[] {
  return records.filter((step) => step.kind !== 'step').map((step) => {
    const replayed = step.cache?.mode === 'self-finalized';
    return {
      api: step.api,
      label: boundedText(step.label),
      status: step.status,
      ...(step.explanation === undefined ? {} : { explanation: boundedText(handoffOf(step, replayed)) }),
      replayed,
    };
  });
}

function handoffOf(step: StepRecord, replayed: boolean): string {
  const explanation = step.explanation ?? '';
  return replayed ? recordedVerdictOf(explanation) : explanation;
}

function boundedText(text: string): string {
  return truncateUtf8(sanitizeText(text), MAX_PRIOR_STEP_FIELD_BYTES);
}

export interface LedgerContext {
  readonly text: string;
  readonly bytes: number;
}

export function serializeLedger(steps: readonly PriorStep[], maxBytes: number): LedgerContext {
  const encoder = new TextEncoder();
  const lines: string[] = [];
  let bytes = 0;
  let index = steps.length - 1;
  for (; index >= 0; index -= 1) {
    const line = formatEntry(steps[index]!, index + 1);
    const size = encoder.encode(`${line}\n`).byteLength;
    if (bytes + size > maxBytes) break;
    bytes += size;
    lines.push(line);
  }
  lines.reverse();
  const dropped = index + 1;
  if (dropped > 0) lines.unshift(`[${dropped} earlier step(s) omitted]`);
  const text = lines.join('\n');
  return { text, bytes: encoder.encode(text).byteLength };
}

function formatEntry(step: PriorStep, position: number): string {
  const label = truncateUtf8(step.label, MAX_LABEL_BYTES);
  const head = `${position}. ${step.api} ${step.status}${label === '' ? '' : ` :: ${label}`}`;
  if (step.explanation === undefined) return head;
  const handoff = truncateUtf8(step.explanation, MAX_HANDOFF_BYTES);
  return `${head}\n   ${step.replayed ? 'recorded in an earlier run' : 'observed'}: ${handoff}`;
}
