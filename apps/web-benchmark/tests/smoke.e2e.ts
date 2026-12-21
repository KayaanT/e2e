import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('home lists the scenarios and opens one', { tags: ['smoke'] }, async ({ screen }) => {
  await screen.navigate('/');
  await expect(screen).toHaveTitle('e2e Web Benchmark');
  await expect(screen.getByRole('heading', 'Benchmark Examples')).toBeVisible();
  await expect(screen.getByRole('link', { name: 'Login Form', exact: false })).toBeVisible();
  await expect(screen.getByRole('link', { name: 'Gift Card Purchase', exact: false })).toBeVisible();

  await screen.getByRole('link', { name: 'Login Form', exact: false }).tap();
  await expect(screen).toHaveURL('/e/login-form');
  await expect(screen.getByRole('heading', 'Login Form')).toBeVisible();

  await screen.getByRole('link', { name: 'Benchmark Examples', exact: false }).tap();
  await expect(screen).toHaveURL('/');
});
