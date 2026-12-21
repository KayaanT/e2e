import { test as core } from 'e2e';
import { test, type WebApp } from '../../src/index.ts';

test('reads the base URL without a cast', async ({ app }) => {
  app satisfies WebApp;
  `${app.baseUrl}/api/users` satisfies string;
  new URL(app.baseUrl) satisfies URL;
});

test.extend<{ api: (path: string) => Promise<Response> }>({
  api: async ({ app }, use) => {
    await use((path) => fetch(`${app.baseUrl}${path}`));
  },
});

core('the generic app has no base URL', async ({ app }) => {
  // @ts-expect-error only the web app type declares baseUrl.
  new URL(app.baseUrl) satisfies URL;
});
