import type { ModelMessage } from 'ai';
import { providerFailureMessage, withHint } from '../../internal/errors.ts';
import { markUnservedModel, unservedModelExplanation } from '../../internal/unserved-model.ts';
import { missingModelError, modelLabel, type ResolvedModel } from '../../config/agent.ts';
import { aiSdk, asSdkLanguageModel, loadAiSdk, type SdkLanguageModel } from '../ai-sdk.ts';
import { MODEL_REQUEST_HEADERS } from '../../internal/client-identity.ts';
import { packageVersion } from '../../internal/package-version.ts';
import { AgentError, isAgentError } from '../error.ts';
import { missingCredentialError, withMissingCredentialNamed } from './missing-credential.ts';
import { isContextOverflow } from './overflow.ts';
import { providerHints } from './provider-hints.ts';
import { withStallGuard } from './stall.ts';
import { isToolChoiceViolation } from './tool-choice.ts';
import {
  inputUpperBound,
  ModelOutputInvalidError,
  parseValidated,
  tokenUpperBound,
  type ModelAdapter,
  type ModelCall,
  type ModelImage,
  type ModelResult,
  type ModelUsage,
} from './adapter.ts';

export const TRANSPORT_RETRIES = 5;

export function createModelAdapter(model: ResolvedModel | undefined, agentName = 'default'): ModelAdapter {
  if (model === undefined) throw missingModelError(agentName);
  const adapterVersion = packageVersion(import.meta.url, '../../../package.json', '0.0.0');
  const languageModel = asSdkLanguageModel(model.model);
  let requestModel: SdkLanguageModel | undefined;

  return {
    provenance: {
      provider: model.provider,
      model: model.id,
      endpoint: 'provider-default',
      adapterVersion: `ai-sdk/${adapterVersion}`,
    },
    async generate<Value>(call: ModelCall<Value>): Promise<ModelResult<Value>> {
      const ai = await loadAiSdk();
      const { generateText, jsonSchema, Output } = ai;
      requestModel ??= withStallGuard(ai, withMissingCredentialNamed(ai, languageModel));
      const hints = providerHints(languageModel);
      const images = call.images ?? [];
      const inputBound = inputUpperBound(call, call.prompt, images);
      let issue: string | undefined;
      const schema = call.schema;
      const providerOptions = hints.providerOptions(call.providerOptions, call.system);
      const settings = {
        model: requestModel,
        instructions: hints.instructions(call.system),
        ...(images.length === 0
          ? { prompt: call.prompt }
          : { messages: [userMessage(call.prompt, images)] }),
        maxOutputTokens: call.maxOutputTokens,
        ...(providerOptions === undefined ? {} : { providerOptions: providerOptions as never }),
        maxRetries: call.maxRetries ?? TRANSPORT_RETRIES,
        headers: MODEL_REQUEST_HEADERS,
        abortSignal: call.signal,
        timeout: call.timeoutMs,
      } as const;
      let finished: FinishedCall | undefined;
      try {
        if (schema === undefined) {
          const result = await generateText(settings);
          finished = result;
          if (result.finishReason === 'error') throw errorFinish(result);
          return { value: parseValidated(call, result.text), usage: readUsage(result, inputBound), reasoning: result.finalStep.reasoningText };
        }
        const result = await generateText({
          ...settings,
          output: Output.object({
            schema: jsonSchema<Value>(schema, {
              validate: (value: unknown) => {
                const validation = call.validate(value);
                if (validation.ok) return { success: true as const, value: validation.value };
                issue = validation.issue;
                return { success: false as const, error: new Error(validation.issue) };
              },
            }),
            name: call.schemaName,
          }),
        });
        finished = result;
        const finishReason = result.finishReason;
        const rawText = result.text;
        const hasParsedOutput = finishReason === 'stop' || (finishReason !== 'tool-calls' && rawText !== '');
        if (!hasParsedOutput) {
          if (finishReason === 'error') throw errorFinish(result);
          throw new ModelOutputInvalidError(
            `model returned no structured output (finish reason: ${result.rawFinishReason ?? finishReason})`,
            rawText === '' ? {} : { rawText },
          );
        }
        const output = result.output;
        return { value: output, usage: readUsage(result, inputBound), reasoning: result.finalStep.reasoningText };
      } catch (cause) {
        throw translateModelError(cause, issue, call.signal, model, finished);
      }
    },
  };
}

function userMessage(prompt: string, images: readonly ModelImage[]): ModelMessage {
  return {
    role: 'user',
    content: [
      { type: 'text', text: prompt },
      ...images.map((image) => ({
        type: 'file' as const,
        data: image.data,
        mediaType: image.mediaType,
      })),
    ],
  };
}

export function instantiateLanguageModel(model: ResolvedModel): SdkLanguageModel {
  return asSdkLanguageModel(model.model);
}

interface UsageCarrier {
  readonly usage?: SdkUsage | undefined;
  readonly text?: string | undefined;
  readonly providerMetadata?:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined;
}

export interface SdkUsage {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly inputTokenDetails?:
    | {
        readonly cacheReadTokens?: number | undefined;
        readonly cacheWriteTokens?: number | undefined;
      }
    | undefined;
}

export function cacheTokenFields(
  usage: SdkUsage | undefined,
): { cacheReadTokens?: number; cacheWriteTokens?: number } {
  const details = usage?.inputTokenDetails;
  return {
    ...(typeof details?.cacheReadTokens === 'number' ? { cacheReadTokens: details.cacheReadTokens } : {}),
    ...(typeof details?.cacheWriteTokens === 'number' ? { cacheWriteTokens: details.cacheWriteTokens } : {}),
  };
}

function readUsage(result: UsageCarrier, inputBound: number): ModelUsage {
  const inputTokens = result.usage?.inputTokens;
  const outputTokens = result.usage?.outputTokens;
  const estimatedCostUsd = readCost(result.providerMetadata);
  const cache = cacheTokenFields(result.usage);
  if (typeof inputTokens === 'number' && typeof outputTokens === 'number') {
    return { inputTokens, outputTokens, ...cache, accounting: 'provider', estimatedCostUsd };
  }
  return {
    inputTokens: inputBound,
    outputTokens: tokenUpperBound(result.text ?? ''),
    ...cache,
    accounting: 'adapter-upper-bound',
    estimatedCostUsd,
  };
}

function errorFinish(result: FinishedCall): AgentError {
  return new AgentError(
    'MODEL_PROVIDER_FAILED',
    `model provider failed: the call ended on an error finish (raw finish reason: ${result.rawFinishReason ?? result.finishReason})`,
  );
}

export function readCost(
  metadata: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined,
): number | undefined {
  const billed = parseCost(metadata?.['gateway']?.['cost']);
  if (billed !== undefined && billed > 0) return billed;
  const market = parseCost(metadata?.['gateway']?.['marketCost']) ?? billed;
  if (market !== undefined) return market;
  const openrouter = metadata?.['openrouter']?.['usage'];
  return typeof openrouter === 'object' && openrouter !== null ? parseCost((openrouter as Record<string, unknown>)['cost']) : undefined;
}

function parseCost(raw: unknown): number | undefined {
  const cost = typeof raw === 'string' ? Number(raw) : raw;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

interface FinishedCall {
  readonly finishReason: string;
  readonly rawFinishReason?: string | undefined;
}

export function isModelRefusal(error: unknown): boolean {
  const { NoObjectGeneratedError } = aiSdk();
  return (
    (NoObjectGeneratedError.isInstance(error) || isToolChoiceViolation(error)) &&
    error.finishReason === 'content-filter'
  );
}

export function modelRefusalError(
  model: Pick<ResolvedModel, 'provider' | 'id'>,
  rawFinishReason: string | undefined,
  cause?: unknown,
): AgentError {
  return new AgentError(
    'MODEL_REFUSED',
    `the model ${modelLabel(model)} refused the request (${rawFinishReason ?? 'content-filter'})`,
    cause === undefined ? undefined : { cause },
  );
}

function translateModelError(
  rawCause: unknown,
  issue: string | undefined,
  signal: AbortSignal,
  model: Pick<ResolvedModel, 'provider' | 'id'>,
  finished: FinishedCall | undefined,
): Error {
  const { APICallError, NoObjectGeneratedError } = aiSdk();
  const cause = unwrapRetry(rawCause);
  if (finished?.finishReason === 'content-filter') return modelRefusalError(model, finished.rawFinishReason, cause);
  if (cause instanceof AgentError) return cause;
  if (signal.aborted) {
    return new AgentError('CANCELLED', 'model call cancelled', { cause });
  }
  if (isAbort(cause)) {
    return new AgentError(
      'STEP_TIMEOUT',
      'model call exceeded the remaining step timeout',
      { cause },
    );
  }
  if (isModelRefusal(cause)) return modelRefusalError(model, undefined, cause);
  if (NoObjectGeneratedError.isInstance(cause)) {
    return new ModelOutputInvalidError(
      issue ?? 'provider response did not match the closed response grammar',
      { ...(cause.text !== undefined ? { rawText: cause.text } : {}), cause },
    );
  }
  if (isContextOverflow(cause)) {
    return new AgentError(
      'CONTEXT_OVERFLOW',
      `the model request exceeded the context window: ${providerFailureMessage(cause)}`,
      { cause },
    );
  }
  const named = unservedModelError(cause) ?? missingCredentialError(cause);
  if (named !== undefined) return named;
  if (APICallError.isInstance(cause)) {
    return new AgentError(
      'MODEL_PROVIDER_FAILED',
      withHint(`model provider failed: ${providerFailureMessage(cause)}`, failureHint(cause)),
      { cause },
    );
  }
  return new AgentError(
    'MODEL_PROVIDER_FAILED',
    `model provider failed: ${providerFailureMessage(cause)}`,
    { cause },
  );
}

export function unservedModelError(cause: unknown): AgentError | undefined {
  if (isUnservedModelError(cause)) return cause;
  const explanation = unservedModelExplanation(cause);
  if (explanation === undefined) return undefined;
  return markUnservedModel(new AgentError('MODEL_UNAVAILABLE', explanation, { cause }), explanation);
}

export function isUnservedModelError(value: unknown): value is AgentError {
  return isAgentError(value) && unservedModelExplanation(value) !== undefined;
}

export function failureHint(cause: unknown): string {
  const failure = unwrapRetry(cause);
  if (!(failure instanceof Error)) return '';
  return credentialHint(failure) || statelessHint(failure);
}

function credentialHint(failure: Error): string {
  const statusCode = (failure as { statusCode?: unknown }).statusCode;
  const rejected =
    statusCode === 401 ||
    statusCode === 403 ||
    /unauthenticated|unauthorized|authentication/i.test(`${failure.name} ${failure.message}`);
  if (!rejected) return '';
  return 'the provider rejected the credential the model instance was created with: check the variable the provider package reads, or the key passed at construction';
}

function statelessHint(failure: Error): string {
  if (!/not persisted when .?store.? is set to false|item with id .+ not found/i.test(failure.message)) return '';
  return 'the provider kept no earlier turn to refer back to: leave store off in the agent providerOptions (the default), or call the provider directly instead of through a gateway';
}

function unwrapRetry(cause: unknown): unknown {
  const { RetryError } = aiSdk();
  if (!RetryError.isInstance(cause) || cause.reason === 'abort') return cause;
  return cause.lastError ?? cause;
}

export function isAbort(cause: unknown): boolean {
  const { RetryError } = aiSdk();
  if (RetryError.isInstance(cause) && cause.reason === 'abort') return true;
  return cause instanceof Error && (cause.name === 'AbortError' || cause.name === 'TimeoutError');
}
