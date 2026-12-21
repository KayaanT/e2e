import { AgentError } from 'e2e';
export function missingKey(role: 'decision' | 'field-text', error: Error): AgentError {
  const variable = /\bthe ([A-Z][A-Z0-9_]*) environment variable\b/.exec(error.message)?.[1];
  const message = variable === undefined
    ? `Set the ${role} model API key.`
    : `Set ${variable} to the ${role} model API key.`;
  return new AgentError('MODEL_UNAVAILABLE', message);
}
