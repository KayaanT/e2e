/**
 * Adapted from microsoft/playwright tests/library/download.spec.ts at v1.64.1.
 * Copyright Microsoft Corporation. Licensed under the Apache License 2.0 (see ../app/playwright/LICENSE).
 * Rewritten against the e2e public API: `page.waitForEvent('download')` is `context.waitForDownload(trigger)`,
 * which saves the file, and `download.path()` is the saved file's `path`. e2e has no
 * `download.url()`, so its assertions are dropped.
 */

import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import fs from 'node:fs';
import path from 'node:path';
import { asset, content, PREFIX } from './helpers.ts';

function respond(headers: Record<string, string>, body = 'Hello world'): string {
  return `/respond?headers=${encodeURIComponent(JSON.stringify(headers))}&body=${encodeURIComponent(body)}`;
}

function assertDownloadToPDF(download: { path: string; suggestedFilename: string }, filePath: string): void {
  expect(download.suggestedFilename).toBe(path.basename(filePath));
  const data = fs.readFileSync(download.path);
  const expectedPrefix = '%PDF';
  for (let i = 0; i < expectedPrefix.length; i++) expect(data[i]).toBe(expectedPrefix.charCodeAt(i));
  expect(data.equals(fs.readFileSync(filePath))).toBe(true);
}

test.describe('download event', { platforms: ['web'], tags: ['playwright'] }, () => {
  test('should report download when navigation turns into download @smoke', async ({ context, screen }) => {
    await screen.navigate('/empty.html');
    let responseOrError: unknown;
    const download = await context.waitForDownload(async () => {
      responseOrError = await screen.navigate(`${PREFIX}/download`).catch((caught: Error) => caught);
    });
    expect(fs.existsSync(download.path)).toBeTruthy();
    expect(fs.readFileSync(download.path).toString()).toBe('Hello world');
    expect(responseOrError instanceof Error).toBeTruthy();
    expect((responseOrError as Error).message).toContain('Download is starting');
    expect(await screen.url()).toBe(`${PREFIX}/empty.html`);
  });

  test('should work with Cross-Origin-Opener-Policy', async ({ context, screen }) => {
    await screen.navigate('/empty.html');
    let responseOrError: unknown;
    const url = respond({ 'content-type': 'application/octet-stream', 'content-disposition': 'attachment', 'cross-origin-opener-policy': 'same-origin' });
    const download = await context.waitForDownload(async () => {
      responseOrError = await screen.navigate(url).catch((caught: Error) => caught);
    });
    expect(fs.existsSync(download.path)).toBeTruthy();
    expect(fs.readFileSync(download.path).toString()).toBe('Hello world');
    expect(responseOrError instanceof Error).toBeTruthy();
    expect((responseOrError as Error).message).toContain('/respond');
    expect((responseOrError as Error).message).not.toContain('headers=');
    expect(await screen.url()).toBe(`${PREFIX}/empty.html`);
  });

  test('should report downloads with acceptDownloads: true', async ({ screen, context }) => {
    await screen.navigate(content(`<a href="${PREFIX}/download">download</a>`));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    expect(fs.existsSync(download.path)).toBeTruthy();
    expect(fs.readFileSync(download.path).toString()).toBe('Hello world');
  });

  test('should report downloads for download attribute', async ({ screen, context }) => {
    await screen.navigate('/empty.html');
    await screen.navigate(content(`<a href="${PREFIX}/chromium-linux.zip" download="foo.zip">download</a>`));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    expect(download.suggestedFilename).toBe('foo.zip');
    expect(fs.existsSync(download.path)).toBeTruthy();
  });

  test('should report non-navigation downloads', async ({ screen, context }) => {
    await screen.navigate('/empty.html');
    await screen.navigate(content(`<a download="file.txt" href="${PREFIX}${respond({ 'content-type': 'application/octet-stream' })}">download</a>`));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    expect(download.suggestedFilename).toBe('file.txt');
    expect(fs.existsSync(download.path)).toBeTruthy();
    expect(fs.readFileSync(download.path).toString()).toBe('Hello world');
  });

  test(`should report download path within page.on('download', …) handler for Files`, async ({ screen, context }) => {
    await screen.navigate(content(`<a href="${PREFIX}/download">download</a>`));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    expect(fs.readFileSync(download.path).toString()).toBe('Hello world');
  });

  test(`should report download path within page.on('download', …) handler for Blobs`, async ({ screen, context }) => {
    await screen.navigate('/download-blob.html');
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    expect(fs.readFileSync(download.path).toString()).toBe('Hello world');
  });

  test('should report alt-click downloads', async ({ screen, context }) => {
    await screen.navigate('/empty.html');
    await screen.navigate(content(`<a href="${PREFIX}${respond({ 'content-type': 'application/octet-stream' })}">download</a>`));
    const download = await context.waitForDownload(() => screen.locator('a').tap({ modifiers: ['Alt'] }));
    expect(fs.existsSync(download.path)).toBeTruthy();
    expect(fs.readFileSync(download.path).toString()).toBe('Hello world');
  });

  test('should report new window downloads', async ({ screen, context }) => {
    await screen.navigate(content(`<a target=_blank href="${PREFIX}/download">download</a>`));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    expect(fs.existsSync(download.path)).toBeTruthy();
  });

  test('should download large binary.zip', async ({ screen, context }) => {
    const fileContent = Buffer.alloc(1 << 20);
    for (let i = 0; i < fileContent.length; i++) fileContent[i] = Math.imul(i + 1, 2654435761) >>> 24;
    await screen.navigate('/empty.html');
    await screen.navigate(content(`<a href="${PREFIX}/binary?bytes=${1 << 20}" download="binary.zip">download</a>`));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    const downloaded = fs.readFileSync(download.path);
    expect(downloaded.byteLength).toBe(fileContent.byteLength);
    expect(downloaded.equals(fileContent)).toBe(true);
  });

  test('should report downloads with interception', async ({ screen, context }) => {
    await context.route(/.*/, (route) => route.continue());
    await screen.navigate(content(`<a href="${PREFIX}/download">download</a>`));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    expect(fs.existsSync(download.path)).toBeTruthy();
    expect(fs.readFileSync(download.path).toString()).toBe('Hello world');
  });

  test('should emit download event from nested iframes', async ({ screen, context }) => {
    const third = content(` <a href="${PREFIX}/download">download</a>`);
    const second = content(`<iframe src="${PREFIX}${third}"></iframe>`);
    await screen.navigate(content(`<iframe src="${PREFIX}${second}"></iframe>`));
    const download = await context.waitForDownload(() => screen.frameLocator('iframe').frameLocator('iframe').locator('a').tap());
    expect(fs.existsSync(download.path)).toBeTruthy();
    expect(fs.readFileSync(download.path).toString()).toBe('Hello world');
  });
});

test.describe('download', { platforms: ['web'], tags: ['playwright'] }, () => {
  test('should be able to download a PDF file', async ({ screen, context }) => {
    await screen.navigate('/empty.html');
    await screen.navigate(content('<a href="/empty.pdf" download>download</a>'));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    assertDownloadToPDF(download, asset('empty.pdf'));
  });

  test('should be able to download a inline PDF file via response interception', async ({ screen, context }) => {
    await screen.navigate('/empty.html');
    await context.route('**/empty.pdf', async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        status: response.status,
        headers: { ...response.headers, 'Content-Disposition': 'attachment' },
        body: await response.body(),
      });
    });
    await screen.navigate(content('<a href="/empty.pdf">open</a>'));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    assertDownloadToPDF(download, asset('empty.pdf'));
  });

  test('should be able to download a inline PDF file via navigation', async ({ screen, context }) => {
    await screen.navigate('/empty.html');
    await screen.navigate(content('<a href="/empty.pdf">open</a>'));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    assertDownloadToPDF(download, asset('empty.pdf'));
  });

  test('should download even if there is no "attachment" value', async ({ screen, context }) => {
    await screen.navigate(content(`<a href="${PREFIX}${respond({ 'content-type': 'application/octet-stream', 'content-disposition': 'filename=foo.txt' })}">download</a>`));
    await context.waitForDownload(() => screen.locator('a').tap());
  });

  test('should convert navigation to a resource with unsupported mime type into download', async ({ context, screen }) => {
    await screen.navigate('/empty.html');
    await context.waitForDownload(async () => {
      await screen.navigate(respond({ 'content-type': 'application/octet-stream' })).catch(() => undefined);
    });
  });

  test('should download links with data url', async ({ screen, context }) => {
    await screen.navigate(content('<a download="SomeFile.txt" href="data:text/plain;charset=utf8;,hello world">Download!</a>'));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    expect(download.suggestedFilename).toBe('SomeFile.txt');
  });

  test('should download successfully when routing', async ({ screen, context }) => {
    await context.route('**/*', (route) => route.continue());
    await screen.navigate('/empty.html');
    await screen.navigate(content(`<a href="${PREFIX}/chromium-linux.zip" download="foo.zip">download</a>`));
    const download = await context.waitForDownload(() => screen.locator('a').tap());
    expect(download.suggestedFilename).toBe('foo.zip');
  });
});
