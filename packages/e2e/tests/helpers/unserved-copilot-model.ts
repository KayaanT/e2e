import { APICallError } from '@ai-sdk/provider';
import { markUnservedModel } from '@e2e-dev/core/lib/internal/unserved-model';
import { copilotRefusal } from '../../src/oauth/providers/github-copilot.ts';
import type { ModelInstance } from '@e2e-dev/core/lib/types';
import { createScriptedInstance } from './scripted-model.ts';

const REFUSED_MODEL_ID = 'claude-haiku-4.5';

export const REFUSAL_EXPLANATION = copilotRefusal(REFUSED_MODEL_ID);

export function refusedCopilotFailure(): APICallError {
  return markUnservedModel(
    new APICallError({
      message: 'The requested model is not supported.',
      url: 'https://api.githubcopilot.com/chat/completions',
      requestBodyValues: {},
      statusCode: 400,
      responseBody: '{"error":{"message":"The requested model is not supported.","code":"model_not_supported","param":"model","type":"invalid_request_error"}}',
    }),
    REFUSAL_EXPLANATION,
  );
}

export function refusedCopilotModel(): ModelInstance {
  return createScriptedInstance('github-copilot.chat', REFUSED_MODEL_ID, async () => {
    throw refusedCopilotFailure();
  });
}
