import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { web, type WebEngine } from '../../src/index.ts';
import { PROTECTED_CREDENTIAL, startFixtureApp, type FixtureApp } from '../helpers/fixture-app.ts';
import { driverOf, testPage, appAt, call, openHandle, startWorker, type AnySurface, type AnyWorker } from '../helpers/harness.ts';

const operation = () => call({ timeoutMs: 30_000 });

interface Booted {
  readonly engine: WebEngine;
  readonly worker: AnyWorker;
  readonly handle: AnySurface;
}

type Credential = { readonly username: string; readonly password: string };

async function withContext(engine: WebEngine, app: FixtureApp, body: (context: Booted) => Promise<void>, basicAuth?: Credential): Promise<void> {
  const { worker } = await startWorker(engine, { app: appAt(app.url) });
  try {
    const { handle } = await openHandle(worker, basicAuth === undefined ? {} : { basicAuth });
    await body({ engine, worker, handle });
  } finally {
    await worker.dispose({ signal: AbortSignal.timeout(30_000) });
  }
}

async function headingAt({ handle }: Booted, url: string): Promise<string> {
  await handle.navigate({ url }, operation());
  const nodes = await handle.locate({ kind: 'query', query: { kind: 'role', value: { kind: 'string', value: 'heading', exact: true } } },
    operation(),
  );
  return nodes[0]?.name ?? '';
}

describe('web({ headers }) and app.basicAuth', () => {
  let app: FixtureApp;
  let other: FixtureApp;
  let otherPort: string;
  let otherSite: string;

  beforeAll(async () => {
    [app, other] = await Promise.all([startFixtureApp(), startFixtureApp()]);
    otherPort = other.url;
    otherSite = other.url.replace('127.0.0.1', 'localhost');
  });

  afterAll(async () => {
    await Promise.all([app.close(), other.close()]);
  });

  it('sends the headers to the app\'s origin only, on every context of the worker', async () => {
    await withContext(web({ headers: { 'X-Fixture-Header': 'let-me-in' } }), app, async (context) => {
      expect(await headingAt(context, `${app.url}/headers`)).toBe('let-me-in');
      expect(await headingAt(context, `${otherPort}/headers`)).toBe('none');
      expect(await headingAt(context, `${otherSite}/headers`)).toBe('none');
      await context.handle.reset(operation());
      expect(await headingAt(context, `${app.url}/headers`)).toBe('let-me-in');
      const { handle, close } = await openHandle(context.worker);
      try {
        const beside = { ...context, handle };
        expect(await headingAt(beside, `${app.url}/headers`)).toBe('let-me-in');
        expect(await headingAt(beside, `${otherSite}/headers`)).toBe('none');
      } finally {
        await close();
      }
    });
  });

  it('sends the headers to an origin credentialOrigins lists, and no other', async () => {
    await withContext(web({ headers: { 'x-fixture-header': 'listed' }, credentialOrigins: [`${otherPort}/`] }), app, async (context) => {
      expect(await headingAt(context, `${otherPort}/headers`)).toBe('listed');
      expect(await headingAt(context, `${otherSite}/headers`)).toBe('none');
    });
  });

  it('follows the origin a request starts on through its redirects', async () => {
    await withContext(web({ headers: { 'x-fixture-header': 'rides-redirects' } }), app, async (context) => {
      app.redirects.set('/to-other-headers', `${otherSite}/headers`);
      expect(await headingAt(context, `${app.url}/to-other-headers`)).toBe('rides-redirects');
      other.redirects.set('/to-app-headers', `${app.url}/headers`);
      expect(await headingAt(context, `${otherSite}/to-app-headers`)).toBe('none');
    });
  });

  it('keeps the headers on a request a test route lets through', async () => {
    await withContext(web({ headers: { 'x-fixture-header': 'through-the-route' } }), app, async (context) => {
      let routed = 0;
      await driverOf(context.handle).route('**/headers', async (route) => {
        routed += 1;
        await route.fallback();
      });
      expect(await headingAt(context, `${app.url}/headers`)).toBe('through-the-route');
      expect(routed).toBe(1);
    });
  });

  it('blocks service workers under headers, since routing never sees a worker\'s requests', async () => {
    const registrations = async (): Promise<number> => {
      await navigator.serviceWorker.register('/sw.js').catch(() => undefined);
      return (await navigator.serviceWorker.getRegistrations()).length;
    };
    await withContext(web(), app, async (plain) => {
      await headingAt(plain, `${app.url}/`);
      expect(await (await testPage(plain.handle)).evaluate(registrations)).toBe(1);
    });
    await withContext(web({ headers: { 'x-fixture-header': 'no-workers' } }), app, async (context) => {
      await headingAt(context, `${app.url}/`);
      expect(await (await testPage(context.handle)).evaluate(registrations)).toBe(0);
    });
  });

  it('answers a basic-auth challenge from the app\'s origin only', async () => {
    await withContext(web(), app, async (unauthenticated) => {
      expect(await headingAt(unauthenticated, `${app.url}/protected`)).toBe('Unauthorized');
    });
    await withContext(web(), app, async (context) => {
      expect(await headingAt(context, `${app.url}/protected`)).toBe('Protected');
      expect(await headingAt(context, `${otherPort}/protected`)).toBe('Unauthorized');
      expect(await headingAt(context, `${otherSite}/protected`)).toBe('Unauthorized');
      app.redirects.set('/to-other-protected', `${otherPort}/protected`);
      expect(await headingAt(context, `${app.url}/to-other-protected`)).toBe('Unauthorized');
      const { handle, close } = await openHandle(context.worker);
      try {
        expect(await headingAt({ ...context, handle }, `${app.url}/protected`)).toBe('Unauthorized');
      } finally {
        await close();
      }
    }, PROTECTED_CREDENTIAL);
  });

  it('answers a challenge from an origin credentialOrigins lists, and no other', async () => {
    await withContext(web({ credentialOrigins: [otherPort] }), app, async (context) => {
      expect(await headingAt(context, `${app.url}/protected`)).toBe('Protected');
      expect(await headingAt(context, `${otherPort}/protected`)).toBe('Protected');
      expect(await headingAt(context, `${otherSite}/protected`)).toBe('Unauthorized');
    }, PROTECTED_CREDENTIAL);
  });

  it('reports the configured user agent to the page, after a context reset too', async () => {
    await withContext(web({ userAgent: 'Mozilla/5.0 e2e-probe playwright' }), app, async (context) => {
      await context.handle.navigate({ url: app.url }, operation());
      const userAgent = async () => (await testPage(context.handle)).evaluate(() => navigator.userAgent);
      expect(await userAgent()).toBe('Mozilla/5.0 e2e-probe playwright');
      await context.handle.reset(operation());
      await context.handle.navigate({ url: app.url }, operation());
      expect(await userAgent()).toBe('Mozilla/5.0 e2e-probe playwright');
    });
  });

  it('runs the page in the configured locale and time zone, after a context reset too', async () => {
    await withContext(web({ locale: 'de-DE', timezoneId: 'Asia/Tokyo' }), app, async (context) => {
      const read = async () =>
        (await testPage(context.handle)).evaluate(() => ({
          language: navigator.language,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          offset: new Date('2026-01-01T00:00:00Z').getTimezoneOffset(),
        }));
      const expected = { language: 'de-DE', timeZone: 'Asia/Tokyo', offset: -540 };
      await context.handle.navigate({ url: app.url }, operation());
      expect(await read()).toEqual(expected);
      await context.handle.reset(operation());
      await context.handle.navigate({ url: app.url }, operation());
      expect(await read()).toEqual(expected);
    });
  });
});
