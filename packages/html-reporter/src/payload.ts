import type { Report } from 'e2e';

export type ReportMedia =
  | { readonly mode: 'link'; readonly base: string }
  | { readonly mode: 'embed'; readonly files: Readonly<Record<string, string>> }
  | { readonly mode: 'none' };

export interface ReportPayload {
  readonly report: Report;
  readonly media: ReportMedia;
  readonly resultsDir: string;
  readonly traces: Readonly<Record<string, string>>;
  readonly sources: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export const PAYLOAD_PLACEHOLDER = '"__E2E_REPORT_PAYLOAD__"';

export function embedPayload(template: string, payload: ReportPayload): string {
  const [head, tail, ...rest] = template.split(PAYLOAD_PLACEHOLDER);
  if (head === undefined || tail === undefined || rest.length > 0) {
    throw new Error('the report page template must hold the payload placeholder exactly once');
  }
  return (
    head +
    JSON.stringify(payload)
      .replaceAll('<', '\\u003c')
      .replaceAll('\u2028', '\\u2028')
      .replaceAll('\u2029', '\\u2029') +
    tail
  );
}
