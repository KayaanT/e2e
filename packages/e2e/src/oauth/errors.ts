import { sanitizeText } from '@e2e-dev/core/lib/internal/errors';
import { processSecrets } from '@e2e-dev/core/lib/run/secrecy';
import { z } from 'zod';

export type OAuthErrorCode =
  | 'NOT_LOGGED_IN'
  | 'LOGIN_REQUIRED'
  | 'FLOW_FAILED'
  | 'CANCELLED'
  | 'TIMEOUT'
  | 'MISCONFIGURED';

export class OAuthError extends Error {
  override readonly name = 'OAuthError';
  constructor(
    readonly code: OAuthErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

const ErrorBodySchema = z
  .object({
    error: z.union([z.string(), z.object({ message: z.string() })]).optional().catch(undefined),
    error_description: z.string().optional().catch(undefined),
    message: z.string().optional().catch(undefined),
  })
  .catch({});

export function vendorText(text: string): string {
  return sanitizeText(processSecrets.redact(text)).slice(0, 200);
}

export async function describeResponse(response: Response): Promise<string> {
  const text = await response.text().catch(() => '');
  if (text === '') return vendorText(`${response.status} ${response.statusText}`.trim());
  try {
    const { error, error_description, message } = ErrorBodySchema.parse(JSON.parse(text));
    const detail = error_description ?? (typeof error === 'object' ? error.message : undefined) ?? message ?? (typeof error === 'string' ? error : undefined);
    return `${response.status}: ${vendorText(detail ?? text)}`;
  } catch {
    return `${response.status}: ${vendorText(text)}`;
  }
}

export async function readJsonBody<T>(source: Pick<Response, 'text'>, schema: z.ZodType<T>, subject: string, invalid = 'is malformed'): Promise<T> {
  const text = await source.text();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw new OAuthError('FLOW_FAILED', `${subject} is not JSON`, { cause });
  }
  const result = schema.safeParse(value);
  if (!result.success) throw new OAuthError('FLOW_FAILED', `${subject} ${invalid}`, { cause: result.error });
  return result.data;
}
