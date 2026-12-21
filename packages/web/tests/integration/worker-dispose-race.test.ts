import { afterAll, beforeAll, expect, it } from 'vitest';
import { web } from '../../src/index.ts';
import { startFixtureApp, type FixtureApp } from '../helpers/fixture-app.ts';
import { appAt, openHandle, startWorker } from '../helpers/harness.ts';

let app: FixtureApp;

beforeAll(async () => {
  app = await startFixtureApp();
});

afterAll(async () => {
  await app?.close();
});

it('fails an open that a dispose overtook instead of returning a handle on a closed browser', async () => {
  const { worker } = await startWorker(web(), { app: appAt(app.url) });
  const opening = openHandle(worker).then(
    () => 'opened',
    (error: unknown) => error,
  );
  await worker.dispose({ signal: AbortSignal.timeout(30_000) });
  expect(await opening).toMatchObject({ name: 'EngineError' });
  await expect(openHandle(worker)).rejects.toMatchObject({ code: 'INVALID_STATE' });
}, 60_000);
