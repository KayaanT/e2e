import type { JsonValue } from '@e2e-dev/core/lib/types';
import { errorCodeToken } from './token.ts';

export interface TelemetryEvent {
  readonly name: string;
  readonly properties: Readonly<Record<string, JsonValue>>;
  readonly at?: string;
}

export const EVENT_CLI_SESSION = 'e2e_cli_session';
export const USAGE_ERROR_CODE = 'CLI_USAGE';

export interface SessionEnd {
  readonly exitCode: number;
  readonly errorCode: string | undefined;
  readonly elapsedMs: number;
}

export function cliSessionEvent(command: string, flags: readonly string[], ended?: SessionEnd): TelemetryEvent {
  return {
    name: EVENT_CLI_SESSION,
    properties: {
      command,
      flags: [...flags],
      ...(ended === undefined
        ? {}
        : {
            exit_code: ended.exitCode,
            error_code: ended.errorCode === undefined ? null : errorCodeToken(ended.errorCode),
            duration_ms: Math.max(0, Math.round(ended.elapsedMs)),
          }),
    },
  };
}
