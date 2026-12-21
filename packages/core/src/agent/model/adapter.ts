import type { JSONSchema7 } from 'ai';
import type { ProviderOptions } from '../../types.ts';
import { AgentError } from '../error.ts';
import type { ExecutorImage } from '../executor.ts';
import type { ProtocolValidation } from '../protocol.ts';

export interface ModelUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  readonly accounting: 'provider' | 'adapter-upper-bound';
  readonly estimatedCostUsd: number | undefined;
}

export interface ModelProvenance {
  readonly provider: string;
  readonly model: string;
  readonly endpoint: string;
  readonly adapterVersion: string;
}

export type ModelImage = ExecutorImage;

export interface ModelCall<Value> {
  readonly system: string;
  readonly prompt: string;
  readonly images?: readonly ModelImage[] | undefined;
  readonly schemaName: string;
  readonly schema: JSONSchema7 | undefined;
  readonly validate: (value: unknown) => ProtocolValidation<Value>;
  readonly maxOutputTokens: number;
  readonly maxInputTokens: number;
  readonly providerOptions?: ProviderOptions | undefined;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  readonly maxRetries?: number | undefined;
}

export interface ModelResult<Value> {
  readonly value: Value;
  readonly usage: ModelUsage;
  readonly reasoning: string | undefined;
}

export interface ModelAdapter {
  readonly provenance: ModelProvenance;
  generate<Value>(call: ModelCall<Value>): Promise<ModelResult<Value>>;
}

export class ModelOutputInvalidError extends AgentError {
  readonly rawText: string | undefined;

  constructor(issue: string, options: { rawText?: string; cause?: unknown } = {}) {
    super('MODEL_OUTPUT_INVALID', issue, options.cause === undefined ? {} : { cause: options.cause });
    this.rawText = options.rawText;
  }
}

const JSON_FENCE_TAGS = ['jsonc', 'json'];

function fenceTagLength(inner: string): number {
  for (const tag of JSON_FENCE_TAGS) {
    if (inner.slice(0, tag.length).toLowerCase() === tag && !/[\w-]/.test(inner.charAt(tag.length))) return tag.length;
  }
  return 0;
}

function parseJsonObject(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.length >= 6 && trimmed.startsWith('```') && trimmed.endsWith('```');
  const inner = fenced ? trimmed.slice(3, -3) : trimmed;
  const body = (fenced ? inner.slice(fenceTagLength(inner)) : inner).trim();
  try {
    return JSON.parse(body);
  } catch (cause) {
    throw new ModelOutputInvalidError('response text is not a single JSON value', {
      rawText: text,
      cause,
    });
  }
}

export function parseValidated<Value>(call: Pick<ModelCall<Value>, 'validate'>, text: string): Value {
  const validation = call.validate(parseJsonObject(text));
  if (!validation.ok) throw new ModelOutputInvalidError(validation.issue, { rawText: text });
  return validation.value;
}

export function inputUpperBound(call: Pick<ModelCall<unknown>, 'system' | 'maxInputTokens'>, prompt: string, images: readonly ModelImage[]): number {
  const bound = tokenUpperBound(call.system) + tokenUpperBound(prompt) + images.reduce((total, image) => total + imageTokenUpperBound(image), 0);
  if (bound > call.maxInputTokens) {
    throw new AgentError('STEP_BUDGET_EXHAUSTED', `model input upper bound ${bound} exceeds the agent's maxInputTokens ${call.maxInputTokens}`);
  }
  return bound;
}

export function tokenUpperBound(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

const IMAGE_TILE_PX = 28;

export function imageTokenUpperBound(image: { width: number; height: number }): number {
  return (
    Math.ceil(Math.max(1, image.width) / IMAGE_TILE_PX) *
    Math.ceil(Math.max(1, image.height) / IMAGE_TILE_PX)
  );
}
