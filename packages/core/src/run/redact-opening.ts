import { AgentError, isAgentError } from '../agent/error.ts';
import { classifyError, ConfigurationError, E2EError, serializeError } from '../internal/errors.ts';
import { redactError } from './secrecy.ts';

export async function redactOpening<T>(open: () => Promise<T>): Promise<T> {
  try {
    return await open();
  } catch (cause) {
    throw redactOpeningError(cause);
  }
}

export function redactOpeningError(cause: unknown): E2EError {
  return redactedCopy(cause, redactError);
}

export function redactedCopy(cause: unknown, redact: (text: string) => string): E2EError {
  const classified = classifyError(cause);
  const safe = serializeError(classified, { redact });
  const details = safe.details === undefined ? {} : { details: safe.details };
  let error: E2EError;
  const agent = isAgentError(cause) ? cause : undefined;
  if (agent !== undefined) {
    error = new AgentError(agent.code, safe.message, {
      blocked: agent.blocked,
      ...(agent.screenshot === undefined ? {} : { screenshot: redact(agent.screenshot) }),
    });
  } else if (safe.category === 'configuration') {
    const code = redact(safe.code) === safe.code ? safe.code : 'INVALID_CONFIG';
    error = new ConfigurationError(code, safe.message, details);
  } else {
    const fallback = safe.category === 'infrastructure' ? 'ENGINE_FAILURE' : 'ERROR';
    const code = redact(safe.code) === safe.code ? safe.code : fallback;
    error = new E2EError(safe.category, code, safe.message, { retryable: safe.retryable, ...details });
  }
  error.name = redact((agent ?? classified).name);
  if (safe.stack === undefined) delete error.stack;
  else error.stack = safe.stack;
  return error;
}
