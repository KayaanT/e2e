import type { Engine } from '@e2e-dev/core/engine';
import { createTest, defineConfig, test as baseTest } from 'e2e';
import { test, web, type WebEngine, type WebExtension, type WebLaunchOptions } from '../../src/index.ts';
import type { WebEngine as EntryWebEngine } from '../../src/engine-entry.ts';
import type { WebResource } from '../../src/provider.ts';

void (web() satisfies WebEngine);
void (web() satisfies Engine);
void (web() satisfies Engine<WebResource, 'web', WebExtension, WebLaunchOptions>);
declare const handle: Engine<WebResource, 'web', WebExtension, WebLaunchOptions>;
handle satisfies WebEngine;
handle satisfies EntryWebEngine;
web().platform satisfies 'web';

test.beforeAll(({ platform }) => { platform satisfies unknown; });
// @ts-expect-error context is a test fixture: a suite hook does not get it
test.beforeAll(({ context }) => { context satisfies unknown; });
const webConfig = { targets: [{ engine: web() }] } as const;
const webConfigTest = baseTest.extend<{}, {}, typeof webConfig>();
webConfigTest('reads the web context', async ({ context }) => { await context.newScreen(); });
// @ts-expect-error context is a test fixture: a suite hook does not get it
webConfigTest.beforeAll(({ context }) => { context satisfies unknown; });

const createdWebTest = createTest(defineConfig({ targets: [{ engine: web() }] }));
createdWebTest('preserves web context on launch()', async ({ launch }) => {
  const second = await launch({ name: 'second' });
  await second.cookies();
  await second.newScreen();
  await second.dispose();
});
