import { ConfigurationError, TestError } from '@e2e-dev/core/engine';

const REFUSED_LINK_SCHEMES: ReadonlySet<string> = new Set(['file:', 'data:', 'javascript:', 'view-source:', 'blob:', 'filesystem:']);

function isRefusedLinkScheme(protocol: string): boolean {
  return REFUSED_LINK_SCHEMES.has(protocol.toLowerCase());
}

const LINK_SHAPE = /^([A-Za-z][A-Za-z0-9+.-]*):\S+$/;

export function isLink(value: string): boolean {
  return LINK_SHAPE.test(value.trim());
}

const DEVICE_REFUSED_SCHEMES: ReadonlySet<string> = new Set(['intent:', 'content:']);

function denyForbiddenScheme(protocol: string): void {
  if (isRefusedLinkScheme(protocol) || DEVICE_REFUSED_SCHEMES.has(protocol.toLowerCase())) {
    throw new ConfigurationError('POLICY_DENIED', `forbidden URL scheme: ${protocol}`);
  }
}

export function linkTarget(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new TestError(
      'INVALID_ARGUMENT',
      'screen.navigate needs a path or an absolute URL such as myapp://orders/42 or https://example.com/verify',
    );
  }
  denyForbiddenScheme(url.protocol);
  return url;
}

export function assertAppId(app: string): void {
  const link = LINK_SHAPE.exec(app.trim());
  if (link === null) return;
  denyForbiddenScheme(`${(link[1] ?? '').toLowerCase()}:`);
  throw new TestError(
    'INVALID_ARGUMENT',
    'an app opens by bundle id, package, or display name; open a deep link or web link with screen.navigate',
  );
}

const LINK_PLACEHOLDER = '<link>';

export function linkLabel(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return LINK_PLACEHOLDER;
  }
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.href;
}

export function appLabel(app: string): string {
  return isLink(app) ? LINK_PLACEHOLDER : app;
}

const HAS_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;

export function checkLinkBase(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') throw new ConfigurationError('INVALID_CONFIG', 'app.linkBase must be a non-empty string');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigurationError('INVALID_CONFIG', 'app.linkBase must be an absolute URL such as https://shop.example.com or a scheme such as shopapp://');
  }
  if (isRefusedLinkScheme(url.protocol)) throw new ConfigurationError('INVALID_CONFIG', `app.linkBase names a refused scheme, ${url.protocol}`);
  if (/[?#]/.test(value)) throw new ConfigurationError('INVALID_CONFIG', 'app.linkBase must have no query or fragment: a path joins its end');
  if (value.trim() !== value) throw new ConfigurationError('INVALID_CONFIG', 'app.linkBase must have no surrounding whitespace');
  return value;
}

export function joinLink(linkBase: string, link: string): string {
  if (HAS_SCHEME.test(link)) return link;
  const tail = link.replace(/^\/+/, '');
  if (linkBase.endsWith('://')) return `${linkBase}${tail}`;
  return `${linkBase.replace(/\/+$/, '')}/${tail}`;
}

const WEB_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:']);

export function navigationLink(input: string, linkBase: string | undefined): URL {
  const trimmed = input.trim();
  if (linkBase === undefined && !HAS_SCHEME.test(trimmed)) {
    throw new ConfigurationError('APP_URL_REQUIRED', `navigation needs app.linkBase to join a path to; the target declares none`);
  }
  let url: URL;
  try {
    url = new URL(linkBase === undefined ? trimmed : joinLink(linkBase, trimmed));
  } catch {
    throw new ConfigurationError('POLICY_DENIED', 'navigate needs a well-formed link');
  }
  denyForbiddenScheme(url.protocol);
  if (url.username !== '' || url.password !== '') throw new ConfigurationError('POLICY_DENIED', 'navigate refuses a link with credentials');
  const own = linkBase === undefined ? undefined : new URL(linkBase).protocol;
  if (!WEB_SCHEMES.has(url.protocol) && url.protocol !== own) {
    const allowed = own === undefined ? 'http(s); declare app.linkBase to open a path or a link on its scheme' : `http(s) or the link base's ${own}`;
    throw new ConfigurationError('POLICY_DENIED', `forbidden URL scheme: ${url.protocol}; navigate takes ${allowed}`);
  }
  return url;
}

export function screenLink(input: string, linkBase: string | undefined): URL {
  if (typeof input !== 'string') throw new TestError('INVALID_ARGUMENT', 'screen.navigate takes the link or path to open, as a string');
  const trimmed = input.trim();
  if (HAS_SCHEME.test(trimmed)) return linkTarget(trimmed);
  if (linkBase === undefined) {
    throw new ConfigurationError('APP_URL_REQUIRED', `screen.navigate() needs app.linkBase to join a path to; the target declares none`);
  }
  return linkTarget(joinLink(linkBase, trimmed));
}

