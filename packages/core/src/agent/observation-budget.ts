import { imageTokenUpperBound } from './model/adapter.ts';

export const INSTRUCTION_RESERVE = 4_096;

const PIXEL_RESERVE = imageTokenUpperBound({ width: 2_560, height: 1_440 });

export const MIN_OBSERVATION_BYTES = 1_024;

export interface ObservationBudgetLimits {
  readonly maxObservationBytes: number;
  readonly maxInputTokens: number;
}

export interface ObservationBudgetRequest {
  readonly fixedBytes: number;
  readonly instructionBytes: number;
  readonly pixels: boolean;
}

export function observationByteBudget(
  limits: ObservationBudgetLimits,
  request: ObservationBudgetRequest,
): number {
  const overhead = request.fixedBytes + request.instructionBytes + INSTRUCTION_RESERVE + (request.pixels ? PIXEL_RESERVE : 0);
  const withinTokenCeiling = Math.max(
    MIN_OBSERVATION_BYTES,
    limits.maxInputTokens - overhead,
  );
  return Math.min(limits.maxObservationBytes, withinTokenCeiling);
}
