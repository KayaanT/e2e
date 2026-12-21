import { packageVersion } from './package-version.ts';

export const USER_AGENT = `e2e/${packageVersion(import.meta.url, '../../package.json', '0.0.0')} (${process.platform}; ${process.arch})`;

export const MODEL_REQUEST_HEADERS: Readonly<Record<string, string>> = {
  'user-agent': USER_AGENT,
  'http-referer': 'https://e2e.com',
  'x-title': 'e2e',
};
