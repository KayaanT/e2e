/** Serves each fixture page at `/<index>`, so every intake loads the same document from the same URL. */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FixturePage } from '../../../packages/web/tests/crosscheck/fixtures.ts';

export interface FixtureServer {
  readonly origin: string;
  urlOf(index: number): string;
  close(): Promise<void>;
}

export async function serveFixtures(pages: readonly FixturePage[]): Promise<FixtureServer> {
  const server: Server = createServer((request, response) => {
    const page = pages[Number((request.url ?? '').slice(1))];
    if (page === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><body>${page.html}</body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    urlOf: (index) => `${origin}/${index}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      }),
  };
}
