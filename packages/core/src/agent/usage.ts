import { bound } from '../internal/text.ts';
import type { StepEvent, StepModelInfo } from '../run/steps.ts';

type Provenance = Pick<StepModelInfo, 'provider' | 'model' | 'endpoint' | 'adapterVersion' | 'policyVersion'>;

interface Usage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  readonly accounting?: StepModelInfo['tokenAccounting'];
  readonly estimatedCostUsd?: number | undefined;
}

export class ModelUsage {
  private records = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private peakTokensPerCall = 0;
  private cacheReadTokens: number | undefined;
  private cacheWriteTokens: number | undefined;
  private accounting: StepModelInfo['tokenAccounting'] = 'provider';
  private estimatedCostUsd: number | null | undefined;

  record(usage: Usage = {}): number {
    this.records += 1;
    const input = tokenCount(usage.inputTokens);
    const output = tokenCount(usage.outputTokens);
    this.inputTokens = this.addTokens(this.inputTokens, input ?? 0);
    this.outputTokens = this.addTokens(this.outputTokens, output ?? 0);
    const tokens = this.addTokens(input ?? 0, output ?? 0);
    this.peakTokensPerCall = Math.max(this.peakTokensPerCall, tokens);
    const cacheRead = tokenCount(usage.cacheReadTokens);
    if (cacheRead !== undefined) this.cacheReadTokens = this.addTokens(this.cacheReadTokens ?? 0, cacheRead);
    const cacheWrite = tokenCount(usage.cacheWriteTokens);
    if (cacheWrite !== undefined) this.cacheWriteTokens = this.addTokens(this.cacheWriteTokens ?? 0, cacheWrite);
    if (input === undefined || output === undefined || usage.accounting === 'adapter-upper-bound') {
      this.accounting = 'adapter-upper-bound';
    }
    const cost = usage.estimatedCostUsd;
    if (this.estimatedCostUsd !== null && cost !== undefined && Number.isFinite(cost) && cost >= 0) {
      const total = (this.estimatedCostUsd ?? 0) + cost;
      this.estimatedCostUsd = Number.isFinite(total) ? total : null;
    }
    return tokens;
  }

  private addTokens(left: number, right: number): number {
    const sum = left + right;
    if (Number.isSafeInteger(sum)) return sum;
    this.accounting = 'adapter-upper-bound';
    return Number.MAX_SAFE_INTEGER;
  }

  report(provenance: Provenance, calls: number): StepModelInfo {
    return {
      ...provenance,
      calls,
      tokenAccounting: calls > this.records ? 'adapter-upper-bound' : this.accounting,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      peakTokensPerCall: this.peakTokensPerCall,
      ...(this.cacheReadTokens === undefined ? {} : { cacheReadTokens: this.cacheReadTokens }),
      ...(this.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: this.cacheWriteTokens }),
      ...(typeof this.estimatedCostUsd === 'number' ? { estimatedCostUsd: this.estimatedCostUsd } : {}),
    };
  }
}

export function tokenFields(usage: Usage = {}): Pick<StepEvent, 'inputTokens' | 'outputTokens'> {
  const inputTokens = tokenCount(usage.inputTokens);
  const outputTokens = tokenCount(usage.outputTokens);
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
  };
}

function tokenCount(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export const MAX_REASONING_CHARS = 600;

export function reasoningField(
  text: string | undefined,
  redact: (text: string) => string,
): Pick<StepEvent, 'reasoning'> {
  const trimmed = text?.trim() ?? '';
  return trimmed === '' ? {} : { reasoning: bound(redact(trimmed), MAX_REASONING_CHARS) };
}
