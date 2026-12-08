/** The cookies of one user context, read and written through the browser's storage. */

import type { Budget } from './budget.ts';
import { sameSiteOf } from './cookies.ts';
import type { BrowserName } from './install/index.ts';
import type { BidiConnection } from './protocol/connection.ts';

/** A cookie, as the fixture reads and writes it. */
export interface BrowserCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly path?: string;
  /** Seconds since the epoch; absent for a session cookie. */
  readonly expires?: number;
  readonly httpOnly?: boolean;
  readonly secure?: boolean;
  readonly sameSite?: 'Strict' | 'Lax' | 'None';
}

/** The cookies the browser stores for a user context. */
export async function storedCookies(connection: BidiConnection, userContext: string, browser: BrowserName): Promise<readonly BrowserCookie[]> {
  const { cookies } = await connection.send('storage.getCookies', { partition: { type: 'storageKey', userContext } });
  return cookies.map((cookie) => ({
    name: cookie.name,
    value: cookie.value.type === 'string' ? cookie.value.value : Buffer.from(cookie.value.value, 'base64').toString('utf8'),
    domain: cookie.domain,
    path: cookie.path,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    ...sameSiteOf(cookie.sameSite, browser),
    ...(cookie.expiry === undefined ? {} : { expires: cookie.expiry }),
  }));
}

/** Sets cookies in a user context, each one through the budget. */
export async function storeCookies(connection: BidiConnection, userContext: string, cookies: readonly BrowserCookie[], budget: Budget): Promise<void> {
  for (const cookie of cookies) {
    await budget.send(() =>
      connection.send('storage.setCookie', {
        partition: { type: 'storageKey', userContext },
        cookie: {
          name: cookie.name,
          value: { type: 'string', value: cookie.value },
          domain: cookie.domain,
          ...(cookie.path === undefined ? {} : { path: cookie.path }),
          ...(cookie.httpOnly === undefined ? {} : { httpOnly: cookie.httpOnly }),
          ...(cookie.secure === undefined ? {} : { secure: cookie.secure }),
          ...(cookie.sameSite === undefined ? {} : { sameSite: cookie.sameSite === 'Strict' ? 'strict' : cookie.sameSite === 'Lax' ? 'lax' : 'none' }),
          ...(cookie.expires === undefined ? {} : { expiry: Math.round(cookie.expires) }),
        },
      }),
    );
  }
}

/** Deletes cookies of a user context: every one, or those listed. */
export async function deleteCookies(connection: BidiConnection, userContext: string, only: readonly BrowserCookie[] | undefined, budget: Budget): Promise<void> {
  const partition = { type: 'storageKey', userContext } as const;
  if (only === undefined) {
    await budget.send(() => connection.send('storage.deleteCookies', { partition }));
    return;
  }
  for (const cookie of only) {
    await budget.send(() => connection.send('storage.deleteCookies', { partition, filter: { name: cookie.name, domain: cookie.domain, ...(cookie.path === undefined ? {} : { path: cookie.path }) } }));
  }
}
