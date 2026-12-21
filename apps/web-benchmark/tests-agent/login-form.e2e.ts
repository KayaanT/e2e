import { test } from '@e2e-dev/web';
import { expect, credentials } from 'e2e';

test('act signs in with the benchmark account', async ({ agent, screen }) => {
  const account = credentials.user('benchmark');
  await screen.navigate('/e/login-form');
  await agent.act('log in with the given credentials', {
    params: { email: account.username, password: account.password },
  });
  await expect(screen.getByTestId('success-message')).toHaveText('Logged in successfully');
});
