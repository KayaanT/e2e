import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test.describe('contexts', { tags: ['auth'] }, () => {
  test('a second user signs in beside a visitor', { sessions: ['admin'] }, async ({ screen, context, launch }) => {
    const admin = await launch({ name: 'admin', session: 'admin' });
    expect(context.name).toBe('default');
    expect(admin.name).toBe('admin');
    expect(admin.target).toBe(context.target);

    await admin.screen.navigate('/dashboard');
    await expect(admin.screen.getByRole('status', 'Greeting')).toHaveText('Welcome back, admin!');
    expect(await admin.screen.url()).toContain('/dashboard');

    await screen.navigate('/dashboard');
    await expect(screen).toHaveURL('/login');
    await expect(screen.getByRole('heading', 'Sign in')).toBeVisible();
  });

  test('each context keeps its own cookies', { session: 'admin', sessions: ['admin-cookie'] }, async ({ screen, launch }) => {
    const other = await launch({ name: 'other-admin', session: 'admin-cookie' });
    const visitor = await launch({ name: 'visitor' });
    await screen.navigate('/dashboard');
    await other.screen.navigate('/dashboard');
    await visitor.screen.navigate('/dashboard');
    await expect(visitor.screen.getByRole('heading', 'Sign in')).toBeVisible();

    await screen.getByRole('link', 'Sign out').tap();
    await expect(screen).toHaveURL('/login');
    await other.screen.navigate('/dashboard');
    await expect(other.screen.getByRole('status', 'Greeting')).toHaveText('Welcome back, admin!');

    const second = await other.newScreen();
    await second.navigate('/login');
    expect((await other.screens()).length).toBe(2);
    await visitor.dispose();
  });
});
