export interface FixtureState {
  searches: number;
  feedRequests: number;
  hangRequests: number;
  readonly todos: Set<string>;
  variant: string | null;
  readonly movesReleased: Set<string>;
}

export type PageRenderer = (state: FixtureState, url: URL) => string;

export function constant(page: string): PageRenderer {
  return () => page;
}

export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}
