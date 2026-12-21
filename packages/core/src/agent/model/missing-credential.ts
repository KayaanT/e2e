import type { AiSdk, SdkLanguageModel } from '../ai-sdk.ts';
import { AgentError } from '../error.ts';

type Environment = Readonly<Record<string, string | undefined>>;

const VARIABLE_NAME = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;

export function unsetKeyVariable(failure: unknown, env: Environment = process.env): string | undefined {
  if (!(failure instanceof Error)) return undefined;
  if (failure.name === 'AI_LoadAPIKeyError') {
    const named = VARIABLE_NAME.exec(failure.message)?.[0];
    return named !== undefined && env[named] === undefined ? named : undefined;
  }
  if (failure.name !== 'GatewayAuthenticationError') return undefined;
  const fellThroughToOidc = failure.cause instanceof Error && failure.cause.name === 'VercelOidcTokenError';
  if (!fellThroughToOidc || env.AI_GATEWAY_API_KEY || env.VERCEL_OIDC_TOKEN) return undefined;
  return 'AI_GATEWAY_API_KEY';
}

class NoCredentialConfigured extends Error {
  constructor(variable: string, cause: unknown) {
    super(`the model has no credential: ${variable} is not set, so no request was sent. Set ${variable}, or pass the key where the model is constructed`, { cause });
    this.name = 'NoCredentialConfigured';
  }
}

export function missingCredentialError(failure: unknown): AgentError | undefined {
  if (!(failure instanceof NoCredentialConfigured)) return undefined;
  return new AgentError('MODEL_UNAVAILABLE', failure.message);
}

export function withMissingCredentialNamed(ai: AiSdk, model: SdkLanguageModel): SdkLanguageModel {
  return ai.wrapLanguageModel({
    model,
    middleware: {
      wrapGenerate: async ({ doGenerate }) => {
        try {
          return await doGenerate();
        } catch (cause) {
          const variable = unsetKeyVariable(cause);
          throw variable === undefined ? cause : new NoCredentialConfigured(variable, cause);
        }
      },
    },
  });
}
