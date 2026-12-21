import type { ReportError } from '../report/build.ts';

const KINDED_CODES: ReadonlySet<string> = new Set(['ENGINE_FAILURE', 'MODEL_PROVIDER_FAILED', 'ERROR']);

const FAILURE_KINDS: readonly (readonly [kind: string, pattern: RegExp])[] = [
  ['auth', /\b(?:401|403|unauthori[sz]ed|forbidden|api key|credentials?|authentication)\b/iu],
  ['rate-limit', /\b(?:429|rate.?limits?|quota|too many requests)\b/iu],
  ['overloaded', /\b(?:529|503|overloaded|capacity|service unavailable)\b/iu],
  ['timeout', /\b(?:timed?\s?out|timeouts?|ETIMEDOUT)\b/iu],
  ['network', /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|EPIPE|fetch failed|socket hang up|network)\b/iu],
  ['server', /\b(?:5\d\d|internal server error|bad gateway)\b/iu],
  ['bad-request', /\b(?:400|422|bad request|invalid request|unprocessable)\b/iu],
  ['device', /\b(?:simulator|emulator|simctl|xcrun|xcodebuild|adb|idb|devices?)\b/iu],
  ['daemon', /\bdaemon\b/iu],
  ['browser', /\b(?:browser|chromium|chrome|webkit|firefox|cdp|page crashed|target closed)\b/iu],
  ['permission', /\b(?:EACCES|EPERM|permission denied|not permitted)\b/iu],
  ['not-found', /\b(?:ENOENT|no such file|not found)\b/iu],
  ['memory', /\b(?:out of memory|heap|ENOMEM)\b/iu],
];

export function failureKind(error: ReportError): string[] {
  if (!KINDED_CODES.has(error.code)) return [];
  const kind = FAILURE_KINDS.find(([, pattern]) => pattern.test(error.message))?.[0] ?? 'other';
  return [`${error.code}:${kind}`];
}
