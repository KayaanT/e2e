import { AgentError, isAgentError, type StepExecutorContext } from 'e2e';
import type { experimental_decide, Experimental_DecisionState } from 'ai';
import { missingKey } from './api-key.ts';
import { recorded } from './budget.ts';
import type { DecisionRequest } from './questions.ts';
import type { DecisionExecutorOptions, DecisionFilterOptions } from './types.ts';
const MAX_RETRIES = 3;
type AiModule = typeof import('ai');
let aiModule: Promise<AiModule> | undefined;
function loadAi(): Promise<AiModule> {
  return (aiModule ??= import('ai'));
}
type DecideResult = Awaited<ReturnType<typeof experimental_decide>>;
export interface BooleanAnswers {
  readonly probabilities: Readonly<Record<string, number | undefined>>;
  readonly usage: DecideResult['usage'];
  readonly providerMetadata: DecideResult['providerMetadata'];
}
export async function decideBooleans(
  { model, providerOptions }: DecisionFilterOptions,
  state: Experimental_DecisionState,
  questions: Readonly<Record<string, string>>,
  abortSignal: AbortSignal,
): Promise<BooleanAnswers> {
  const { experimental_decide } = await loadAi();
  const { answers, usage, providerMetadata } = await experimental_decide({
    model,
    state,
    questions: Object.fromEntries(Object.entries(questions).map(([id, instructions]) => [id, { type: 'boolean' as const, instructions }])),
    ...(providerOptions === undefined ? {} : { providerOptions }),
    maxRetries: MAX_RETRIES,
    abortSignal,
  });
  return { probabilities: Object.fromEntries(Object.keys(questions).map((id) => [id, answers[id]?.probability])), usage, providerMetadata };
}
type Selection = ({ readonly choice: string; readonly score?: never } | { readonly score: number; readonly choice?: never }) & {
  readonly probability: number;
};
export type Decision = Selection & { readonly confidence: number };
interface RawAnswer {
  readonly type: string;
  readonly choice?: string;
  readonly score?: number;
  readonly probabilities?: Record<string, number>;
}
export async function decide(
  ctx: StepExecutorContext,
  model: DecisionExecutorOptions['model'],
  request: DecisionRequest,
  providerOptions?: DecisionExecutorOptions['providerOptions'],
): Promise<Record<string, Decision>> {
  const screenshot = request.screenshot;
  const state: Experimental_DecisionState =
    screenshot === undefined
      ? request.state
      : [{ type: 'json', value: request.state }, { type: 'file', mediaType: screenshot.mediaType, data: screenshot.data }];
  const ai = await loadAi();
  let answers: Record<string, RawAnswer>;
  let providerMetadata: Record<string, Record<string, unknown>> | undefined;
  try {
    ({ answers, providerMetadata } = await recorded(ctx, model, async () => {
      const result = await ai.experimental_decide({
        model,
        state,
        questions: request.questions,
        ...(providerOptions === undefined ? {} : { providerOptions }),
        maxRetries: MAX_RETRIES,
        abortSignal: ctx.signal,
      });
      return {
        value: {
          answers: result.answers,
          providerMetadata: result.providerMetadata,
        },
        usage: result.usage,
        modelId: result.response.modelId,
      };
    }));
  } catch (error) {
    throw decideError(ai, error, ctx.signal);
  }
  const decisions: Record<string, Decision> = {};
  for (const [id, answer] of Object.entries(answers)) {
    decisions[id] = { ...selected(answer), confidence: reportedConfidence(providerMetadata, id) };
  }
  return decisions;
}
function selected(answer: RawAnswer | undefined): Selection {
  if (answer === undefined || (answer.type !== 'choice' && answer.type !== 'score')) {
    throw new AgentError('MODEL_OUTPUT_INVALID', 'The decision model returned no choice or score answer.');
  }
  if (answer.type === 'score') {
    const score = answer.score;
    if (typeof score !== 'number' || !Number.isFinite(score)) {
      throw new AgentError('MODEL_OUTPUT_INVALID', 'The decision model returned a score answer without a score.');
    }
    if (answer.probabilities === undefined) return { probability: 1, score };
    let nearby = 0;
    for (const [level, probability] of Object.entries(answer.probabilities)) {
      if (Math.abs(Number(level) - score) <= 0.5) nearby += probability;
    }
    return { probability: Math.min(1, nearby), score };
  }
  const choice = answer.choice ?? '';
  if (answer.probabilities === undefined) return { choice, probability: 1 };
  const probability = answer.probabilities[choice] ?? 0;
  if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
    throw new AgentError('MODEL_OUTPUT_INVALID', 'The decision model returned a probability outside [0, 1].');
  }
  return { choice, probability };
}
function reportedConfidence(metadata: Record<string, Record<string, unknown>> | undefined, id: string): number {
  for (const section of Object.values(metadata ?? {})) {
    const confidence = section['confidence'];
    if (confidence !== null && typeof confidence === 'object' && !Array.isArray(confidence)) {
      const value = (confidence as Record<string, unknown>)[id];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
  }
  return 0;
}
function decideError(ai: AiModule, error: unknown, signal: AbortSignal): unknown {
  signal.throwIfAborted();
  if (isAgentError(error)) return error;
  if (ai.LoadAPIKeyError.isInstance(error)) return missingKey('decision', error);
  if (ai.InvalidArgumentError.isInstance(error)) return error;
  const refusedIds = refused(ai, error);
  if (refusedIds !== undefined) {
    const which = refusedIds.length === 0 ? 'a question' : refusedIds.map((id) => JSON.stringify(id)).join(', ');
    return new AgentError('MODEL_OUTPUT_INVALID', `The decision model refused to answer ${which}.`);
  }
  if (ai.InvalidResponseDataError.isInstance(error) || ai.TypeValidationError.isInstance(error) || ai.JSONParseError.isInstance(error)) {
    return new AgentError('MODEL_OUTPUT_INVALID', 'The decision model returned an invalid answer.');
  }
  return new AgentError('MODEL_PROVIDER_FAILED', 'The decision model call failed.');
}
function refused(ai: AiModule, error: unknown): readonly string[] | undefined {
  if (ai.Experimental_DecisionRefusalError.isInstance(error)) return error.questionIds;
  if (!ai.InvalidResponseDataError.isInstance(error)) return undefined;
  const answers = error.data;
  if (typeof answers !== 'object' || answers === null) return undefined;
  const ids = Object.entries(answers as Record<string, unknown>)
    .filter(([, answer]) => typeof answer === 'object' && answer !== null && (answer as { type?: unknown }).type === 'refusal')
    .map(([id]) => id);
  return ids.length === 0 ? undefined : ids;
}
