import { expect, openScenario, test } from './fixtures.ts';

test.describe('permission prompt', () => {
  test.beforeEach(async ({ context }) => {
    await context.setPermission('microphone', 'reset');
    await openScenario(context, 'Permission Prompt');
  });

  const ALERT_PLATFORMS = process.env.CI === 'true' ? { platforms: ['android'] } : {};
  test('allowing the system dialog enables the microphone', ALERT_PLATFORMS, async ({ context, screen }) => {
    await screen.getByTestId('request-permission').tap();
    await context.alert('accept');
    await expect(screen.getByTestId('success-message')).toHaveText('Microphone enabled');
  });

  test('a denied prompt recovers once the permission is granted outside', ALERT_PLATFORMS, async ({ app, context, screen }) => {
    await screen.getByTestId('request-permission').tap();
    await context.alert('dismiss');
    await expect(screen.getByTestId('denied-banner')).toBeVisible();
    await context.setPermission('microphone', 'grant');
    await app.close();
    await app.open();
    await openScenario(context, 'Permission Prompt');
    await screen.getByTestId('request-permission').tap();
    await expect(screen.getByTestId('success-message')).toHaveText('Microphone enabled');
  });
});

test('permissions all grants the microphone without a system dialog', async ({ app, context, screen }) => {
  await context.setPermission('microphone', 'reset');
  await app.close();
  await app.open({ permissions: 'all' });
  await openScenario(context, 'Permission Prompt');
  await screen.getByTestId('request-permission').tap();
  await expect(screen.getByTestId('success-message')).toHaveText('Microphone enabled');
});

test('sequential onboarding echoes the exact values', async ({ context, screen }) => {
  await openScenario(context, 'Sequential Onboarding');
  await screen.getByTestId('email-input').fill('jane@example.com');
  await screen.keyboard.dismiss();
  await screen.getByTestId('continue-button').tap();

  await screen.getByTestId('first-name-input').fill('Jane');
  await screen.keyboard.dismiss();
  await screen.getByTestId('last-name-input').fill('Merchant');
  await screen.keyboard.dismiss();
  await screen.getByTestId('continue-button').tap();

  await screen.getByTestId('phone-input').fill('0612435678');
  await screen.keyboard.dismiss();
  await screen.getByTestId('continue-button').tap();

  await expect(screen.getByTestId('success-message')).toHaveText('Onboarding complete');
  await expect(screen.getByTestId('echo-email')).toHaveText('jane@example.com');
  await expect(screen.getByTestId('echo-name')).toHaveText('Jane Merchant');
  await expect(screen.getByTestId('echo-phone')).toHaveText('0612435678');
});

test('isKeyboardShown follows the keyboard up and through a dismissal', { platforms: ['ios'] }, async ({ context, screen }) => {
  await openScenario(context, 'Sequential Onboarding');
  await screen.getByTestId('email-input').fill('jane@example.com');
  await expect.poll(() => screen.keyboard.isShown()).toBe(true);
  await screen.keyboard.dismiss();
  await expect.poll(() => screen.keyboard.isShown()).toBe(false);
});

test('a control under the keyboard reads hidden and refuses a tap until the keyboard is dismissed', { platforms: ['ios'] }, async ({ context, screen }) => {
  await openScenario(context, 'Sequential Onboarding');
  await screen.getByTestId('email-input').fill('jane@example.com');
  const continueButton = screen.getByTestId('continue-button');
  await expect(continueButton).toBeHidden();
  const error = await continueButton.tap().catch((e: unknown) => e);
  expect(error).toMatchObject({ code: 'ACTION_FAILED', message: expect.stringContaining('keyboard') });
  await expect(screen.getByTestId('email-input')).toHaveValue('jane@example.com');
  await expect(screen.getByTestId('onboarding-step-email')).toBeVisible();

  await screen.keyboard.dismiss();
  await expect(continueButton).toBeVisible();
  await continueButton.tap();
  await expect(screen.getByTestId('first-name-input')).toBeVisible();
});

test('a shake is sent without an error and leaves the screen readable', async ({ context, screen }) => {
  await openScenario(context, 'Sequential Onboarding');
  await context.shake();
  await expect(screen.getByTestId('email-input')).toBeVisible();
});

test('a lock and an unlock both complete, isLocked reads each state, and the app stays readable', { platforms: ['android'] }, async ({ context, screen }) => {
  await openScenario(context, 'Sequential Onboarding');
  expect(await context.isLocked()).toBe(false);
  try {
    await context.lock();
    expect(await context.isLocked()).toBe(true);
  } catch (error) {
    await context.unlock().catch(() => undefined);
    throw error;
  }
  await context.unlock();
  expect(await context.isLocked()).toBe(false);
  await expect(screen.getByTestId('email-input')).toBeVisible();
});

test('onboarding rejects a malformed email before advancing', async ({ context, screen }) => {
  await openScenario(context, 'Sequential Onboarding');
  await screen.getByTestId('email-input').fill('jane');
  await screen.keyboard.dismiss();
  await screen.getByTestId('continue-button').tap();
  await expect(screen.getByTestId('step-error')).toHaveText('Enter a valid email address');
  await expect(screen.getByTestId('onboarding-step-email')).toBeVisible();
});

test('dismissing the keyboard over choice controls leaves them as they were', async ({ context, screen }) => {
  await openScenario(context, 'Choice Controls');
  await screen.getByTestId('size-medium').tap();
  await screen.getByTestId('topping-cheese').tap();
  await screen.getByTestId('topping-olives').tap();
  await screen.getByTestId('rush-delivery').tap();
  await screen.getByTestId('delivery-notes').fill('Ring twice');
  await screen.keyboard.dismiss();
  await expect(screen.getByTestId('keyboard-warning')).toBeHidden();
  await screen.getByTestId('place-order').tap();
  await expect(screen.getByTestId('success-message')).toHaveText('Order placed: Medium with Cheese, Olives (rush)');
});
