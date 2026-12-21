/**
 * Adapted from microsoft/playwright tests/page/page-filechooser.spec.ts at v1.64.1.
 * Copyright Microsoft Corporation. Licensed under the Apache License 2.0 (see ../app/playwright/LICENSE).
 * Rewritten against the e2e public API: a file chooser is answered by `setInputFiles` on the control whose
 * click opens it, so the page's own `click()` on the input is a button that does it.
 */

import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { asset, content, CROSS, PREFIX } from './helpers.ts';

const PICKER = "<input type=file><button onclick=\"document.querySelector('input').click()\">pick</button>";

const readPicked = `() => {
  const picker = document.querySelector('input');
  window.picked = new Promise((x) => { picker.oninput = x; }).then(() => {
    const reader = new FileReader();
    const promise = new Promise((fulfill) => { reader.onload = fulfill; });
    reader.readAsText(picker.files[0]);
    return promise.then(() => reader.result);
  });
}`;

test.describe('page filechooser', { platforms: ['web'], tags: ['playwright'] }, () => {
  test('should upload multiple large files', async ({ screen }) => {
    const filesCount = 10;
    await screen.navigate('/input/fileupload-multi.html');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-chooser-'));
    try {
      const uploadFile = path.join(dir, '50MB_1.zip');
      const str = 'A'.repeat(1024);
      const stream = fs.createWriteStream(uploadFile);
      for (let i = 0; i < 49 * 1024; i++) {
        await new Promise<void>((fulfill, reject) => stream.write(str, (error) => (error ? reject(error) : fulfill())));
      }
      await new Promise((fulfill) => stream.end(fulfill));
      const uploadFiles = [uploadFile];
      for (let i = 2; i <= filesCount; i++) {
        const dstFile = path.join(dir, `50MB_${i}.zip`);
        fs.copyFileSync(uploadFile, dstFile);
        uploadFiles.push(dstFile);
      }
      await screen.evaluate("() => { const button = document.createElement('button'); button.textContent = 'pick'; button.type = 'button'; button.onclick = () => document.querySelector('input[type=\"file\"]').click(); document.body.append(button); }");
      await screen.locator('button').setInputFiles(uploadFiles);
      const filesLen = await screen.evaluate('document.getElementsByTagName("input")[0].files.length');
      expect(filesLen).toEqual(filesCount);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('should work when file input is not attached to DOM', async ({ screen }) => {
    await screen.navigate(content(`<button onclick="window.picked = (async () => {
      const el = document.createElement('input');
      el.type = 'file';
      el.click();
      await new Promise(x => el.oninput = x);
      const reader = new FileReader();
      const promise = new Promise(fulfill => reader.onload = fulfill);
      reader.readAsText(el.files[0]);
      return promise.then(() => reader.result);
    })()">pick</button>`));
    await screen.locator('button').setInputFiles(asset('file-to-upload.txt'));
    expect(await screen.evaluate('() => window.picked')).toBe('contents of the file');
  });

  test('should accept single file', async ({ screen }) => {
    await screen.navigate(content("<input type=file oninput='javascript:console.timeStamp()'><button onclick=\"document.querySelector('input').click()\">pick</button>"));
    await screen.locator('button').setInputFiles(asset('file-to-upload.txt'));
    expect(await screen.evaluate("() => document.querySelector('input').files.length")).toBe(1);
    expect(await screen.evaluate("() => document.querySelector('input').files[0].name")).toBe('file-to-upload.txt');
  });

  test('should be able to read selected file', async ({ screen }) => {
    await screen.navigate(content(PICKER));
    await screen.evaluate(readPicked);
    await screen.locator('button').setInputFiles(asset('file-to-upload.txt'));
    expect(await screen.evaluate('() => window.picked')).toBe('contents of the file');
  });

  test('should be able to reset selected files with empty file list', async ({ screen }) => {
    await screen.navigate(content(PICKER));
    const watchLength = "() => { const picker = document.querySelector('input'); window.picked = new Promise((x) => { picker.oninput = x; }).then(() => picker.files.length); }";
    await screen.evaluate(watchLength);
    await screen.locator('button').setInputFiles(asset('file-to-upload.txt'));
    expect(await screen.evaluate('() => window.picked')).toBe(1);
    await screen.evaluate(watchLength);
    await screen.locator('button').setInputFiles([]);
    expect(await screen.evaluate('() => window.picked')).toBe(0);
  });

  test('should emit event after navigation', async ({ screen }) => {
    await screen.navigate(`${PREFIX}/empty.html`);
    await screen.navigate(content(PICKER));
    await screen.locator('button').setInputFiles(asset('file-to-upload.txt'));
    expect(await screen.evaluate("() => document.querySelector('input').files.length")).toBe(1);
    await screen.navigate(`${CROSS}/empty.html`);
    await screen.navigate(`${CROSS}${content(PICKER)}`);
    await screen.locator('button').setInputFiles(asset('file-to-upload.txt'));
    expect(await screen.evaluate("() => document.querySelector('input').files.length")).toBe(1);
  });
});
