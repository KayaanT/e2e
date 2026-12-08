import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { content } from './helpers.ts';

const RECEIPT = content(`<title>Receipt</title>
<h1>Receipt</h1>
<label>Note <input id="note"></label>
<button onclick="opener.document.getElementById('status').textContent = 'Paid: ' + note.value">Confirm</button>`);

const CHECKOUT = content(`<title>Checkout</title>
<button onclick="window.open('${RECEIPT}')">Pay</button>
<p id="status" role="status">Unpaid</p>`);

test.describe('context screens', { platforms: ['web'] }, () => {
  test.beforeEach(async ({ app }) => {
    await app.open(CHECKOUT);
  });

  test('fails as ACTION_FAILED when the trigger opens no screen', async ({ screen, context }) => {
    const waiting = context.waitForScreen(() => screen.getByRole('status').tap(), { timeout: 400 });
    await expect(waiting).rejects.toMatchObject({ code: 'ACTION_FAILED', message: expect.stringContaining('no new screen was open in time') });
  });

  test('drives a popup as its own screen while screen stays on the opener', async ({ screen, context, browser }) => {
    const popup = await context.waitForScreen(() => screen.getByRole('button', 'Pay').tap());
    // A popup is listed once its navigation commits, which is before its document has a title.
    await expect.poll(() => popup.title()).toBe('Receipt');
    expect(await popup.url()).toContain('/content?html=');
    // Opening it did not make it the active tab.
    await expect(browser).toHaveTitle('Checkout');
    expect([await screen.isActive(), await popup.isActive()]).toEqual([true, false]);
    // A matcher finds the open popup by its URL or title, and waits for one that is not open yet.
    expect((await context.waitForScreen({ title: 'Receipt', url: /\/content\?html=/ })) === popup).toBe(true);
    await expect(context.waitForScreen({ title: 'Refund' }, { timeout: 400 })).rejects.toMatchObject({
      code: 'ACTION_FAILED',
      message: expect.stringContaining('no screen with title "Refund" was open in time; open: "Checkout", "Receipt"'),
    });
    await popup.getByRole('textbox', 'Note').fill('order 7');
    await popup.getByRole('button', 'Confirm').tap();

    await popup.activate();
    expect([await screen.isActive(), await popup.isActive()]).toEqual([false, true]);
    await expect(browser).toHaveTitle('Receipt');
    // The popup is the active tab, and `screen` still reads the opener.
    await expect(screen.getByRole('status')).toHaveText('Paid: order 7');
    await expect(screen.getByRole('heading', 'Receipt')).toHaveCount(0);
    expect(await screen.title()).toBe('Checkout');
    // `expect(screen)` is the screenshot matcher, so identity is compared outside it.
    expect((await context.screens()).map((each) => (each === screen ? 'screen' : each === popup ? 'popup' : 'other'))).toEqual(['screen', 'popup']);
    expect((await context.screens({ title: /^Rec/ })).map((each) => each === popup)).toEqual([true]);

    await popup.close();
    expect(await popup.isClosed()).toBe(true);
    expect((await context.screens()).map((each) => each === screen)).toEqual([true]);
    await expect(browser).toHaveTitle('Checkout');
    await expect(screen.getByRole('status')).toHaveText('Paid: order 7');
  });

  test('types into the screen it is called on, whichever tab is active', async ({ screen, context }) => {
    const popup = await context.waitForScreen(() => screen.getByRole('button', 'Pay').tap());
    await popup.getByRole('textbox', 'Note').focus();
    await popup.keyboard.type('by keys');
    await popup.keyboard.press('Backspace');
    await expect(popup.getByRole('textbox', 'Note')).toHaveValue('by key');
  });
});
