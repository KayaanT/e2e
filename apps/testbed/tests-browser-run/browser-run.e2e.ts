import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

for (let n = 0; n < 4; n++) {
  test(`cookies and local storage start empty ${n}`, async ({ app, context }) => {
    await app.open('/forms');
    expect(await context.cookies()).toEqual([]);
    expect(await context.evaluate('() => localStorage.getItem("previous-attempt")')).toBe(null);
    await context.evaluate('() => { localStorage.setItem("previous-attempt", "dirty"); document.cookie = "previous=dirty; Path=/"; }');
  });
}

test('network interception, dialogs and iframe actions work remotely', async ({ app, context, screen }) => {
  await context.route('**/api/users', (route) => route.fulfill({ json: [{ name: 'Browser Run' }] }));
  await app.open('/forms');
  expect(await context.evaluate("async () => (await fetch('/api/users')).json()")).toEqual([{ name: 'Browser Run' }]);
  await app.open('/dialogs');
  await context.onDialog('accept');
  await screen.getByRole('button', 'Delete everything').tap();
  await expect(screen.getByRole('status', 'Decision')).toHaveText('deleted');
  await app.open('/frames');
  const editor = screen.frameLocator('#editor');
  await editor.getByLabel('Note').fill('Cloudflare iframe');
  await editor.getByRole('button', 'Save note').tap();
  await expect(editor.getByRole('status', 'Note state')).toHaveText('saved: Cloudflare iframe');
});
