import { platformOpenCommand, type BrowserCommand } from '../internal/open-browser.ts';

const OPENABLE_PROTOCOLS = new Set(['http:', 'https:']);

export function browserCommand(platform: NodeJS.Platform, url: string): BrowserCommand | undefined {
  const openable = openableUrl(url);
  if (openable === undefined) return undefined;
  return platformOpenCommand(platform, openable);
}

function openableUrl(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  return OPENABLE_PROTOCOLS.has(parsed.protocol) ? parsed.href : undefined;
}
