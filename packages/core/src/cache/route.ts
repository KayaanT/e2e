type Route =
  | {
      readonly kind: 'url';
      readonly origin?: string;
      readonly segments: readonly string[];
      readonly query: readonly string[];
    }
  | { readonly kind: 'opaque'; readonly location: string };

const PARAM = ':id';

const MINTED_SEGMENT: readonly RegExp[] = [
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{8,}$/i,
  /^\d+$/,
  /^(?=(?:[^\d]*\d){2})(?=.*[A-Za-z])[A-Za-z0-9_-]{12,}$/,
  /^[A-Za-z]+-\d{2,}$/,
  /\s/,
];

const MINTED_VALUE: readonly RegExp[] = [
  ...MINTED_SEGMENT,
  /^(?=(?:[^\d]*\d){2})(?=.*[A-Za-z])[\w.~+/=:-]{12,}$/,
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/,
];

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function appLocation(location: string, appOrigin: string | undefined): string {
  if (appOrigin === undefined || !URL.canParse(location)) return location;
  const url = new URL(location);
  return url.origin === appOrigin ? `${url.pathname}${url.search}${url.hash}` : location;
}

const URL_ORIGIN_PREFIX = /^\s*[a-z][a-z\d+.-]*:[/\\]*[^/?#\\]*/i;

export function appNavigation(url: string, appOrigin: string | undefined): string {
  if (appOrigin === undefined || !URL.canParse(url)) return url;
  const parsed = new URL(url);
  if (parsed.origin !== appOrigin || parsed.username !== '' || parsed.password !== '') return url;
  const prefix = URL_ORIGIN_PREFIX.exec(url)?.[0];
  if (prefix === undefined) return url;
  const rest = url.slice(prefix.length);
  const path = rest.startsWith('/') ? rest : `/${rest}`;
  return URL.canParse(path, appOrigin) && new URL(path, appOrigin).href === parsed.href ? path : url;
}

function locationParts(location: string): { readonly origin?: string; readonly pathname: string; readonly search: string } | undefined {
  let origin: string | undefined;
  let rest = location;
  if (URL.canParse(location)) {
    const url = new URL(location);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    origin = url.origin;
    rest = `${url.pathname}${url.search}${url.hash}`;
  } else if (!location.startsWith('/')) {
    return undefined;
  }
  const hashAt = rest.indexOf('#');
  const fragment = hashAt === -1 ? '' : rest.slice(hashAt + 1);
  const [documentPath, documentSearch] = splitOnce(hashAt === -1 ? rest : rest.slice(0, hashAt), '?');
  if (!fragment.startsWith('/')) return { ...(origin === undefined ? {} : { origin }), pathname: documentPath, search: documentSearch };
  const [fragmentPath, fragmentSearch] = splitOnce(fragment, '?');
  return {
    ...(origin === undefined ? {} : { origin }),
    pathname: fragmentPath,
    search: [documentSearch, fragmentSearch].filter((part) => part !== '').join('&'),
  };
}

function splitOnce(text: string, separator: string): readonly [string, string] {
  const at = text.indexOf(separator);
  return at === -1 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
}

function queryTerms(search: string): string[] {
  const terms: string[] = [];
  for (const [key, value] of new URLSearchParams(search)) {
    const minted = (text: string) => text !== '' && MINTED_VALUE.some((pattern) => pattern.test(text));
    terms.push(`${minted(key) ? PARAM : key}=${minted(value) ? PARAM : value}`);
  }
  return terms.toSorted();
}

function routeOf(location: string): Route {
  const parts = locationParts(location);
  if (parts === undefined) return { kind: 'opaque', location };
  const segments = parts.pathname
    .split('/')
    .filter((raw) => raw !== '')
    .map((raw) => {
      const text = decodeSegment(raw);
      return MINTED_SEGMENT.some((pattern) => pattern.test(text)) ? PARAM : text;
    });
  return { kind: 'url', ...(parts.origin === undefined ? {} : { origin: parts.origin }), segments, query: queryTerms(parts.search) };
}

export function sameRoute(recorded: string, live: string): boolean {
  return routeIdentity(routeOf(recorded)) === routeIdentity(routeOf(live));
}

function routeIdentity(route: Route): string {
  return JSON.stringify(route.kind === 'opaque' ? [route.location] : [route.origin ?? null, route.segments, route.query]);
}
