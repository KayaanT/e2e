import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { failure } from './helpers.ts';

test.describe('dialogs', { platforms: ['web'] }, () => {
  test('accepting a confirm dialog', async ({ app, screen, context }) => {
    await app.open('/dialogs');
    const dispose = await context.onDialog('accept');
    await screen.getByRole('button', 'Delete everything').tap();
    await expect(screen.getByRole('status', 'Decision')).toHaveText('deleted');
    await dispose();
  });

  test('dismissing a confirm dialog', async ({ app, screen, context }) => {
    await app.open('/dialogs');
    const dispose = await context.onDialog('dismiss');
    await screen.getByRole('button', 'Delete everything').tap();
    await expect(screen.getByRole('status', 'Decision')).toHaveText('kept');
    await dispose();
  });

  test('a throwing handler dismisses its unanswered dialog', async ({ app, context }) => {
    await app.open('/dialogs');
    await context.onDialog(() => { throw new Error('handler exploded'); });
    expect(await context.evaluate('confirm("Really delete everything?")')).toBe(false);
    expect(await failure(() => context.title())).toHaveProperty('code', 'ENGINE_FAILURE');
    expect(await context.title()).toBe('Dialogs');
  });
});

test.describe('frames', { platforms: ['web'] }, () => {
  test('queries and actions scoped inside an iframe', async ({ screen, app }) => {
    await app.open('/frames');
    const editor = screen.frameLocator('#editor');
    await editor.getByLabel('Note').fill('hello from outside');
    await editor.getByRole('button', 'Save note').tap();
    await expect(editor.getByRole('status', 'Note state')).toHaveText(
      'saved: hello from outside',
    );
  });

  test('frame queries do not leak into the host page', async ({ app, screen }) => {
    await app.open('/frames');
    await expect(screen.getByRole('heading', 'Frames')).toBeVisible();
    await expect(screen.frameLocator('#editor').getByRole('heading', 'Frames')).toBeHidden();
  });
});

test.describe('downloads', { platforms: ['web'] }, () => {
  test('waits for a triggered download', async ({ app, screen, context }) => {
    await app.open('/downloads');
    const download = await context.waitForDownload(() =>
      screen.getByRole('link', 'Download report').tap(),
    );
    expect(download.suggestedFilename).toBe('report.csv');
    expect(path.isAbsolute(download.absolutePath)).toBe(true);
    expect(download.path).toBe(download.absolutePath);
    expect(readFileSync(download.absolutePath, 'utf8')).toBe('id,name\n1,Ada\n2,Grace\n');
  });
});
