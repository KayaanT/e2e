import { test } from '@e2e-dev/web';
import { expect, credentials } from 'e2e';

test('act drives a multi-action todo flow', async ({ agent, screen }) => {
  await screen.navigate('/todos');
  await agent.act('add two todos named "Buy milk" and "Walk the dog", then mark "Buy milk" as done');
  await expect(screen.getByRole('status')).toHaveText('1 remaining');
  await expect(screen.getByText('Buy milk')).toBeVisible();
  await expect(screen.getByText('Walk the dog')).toBeVisible();
});

test('act completes the workspace wizard end to end', async ({ agent, screen }) => {
  await screen.navigate('/wizard');
  await agent.act('create a workspace named "Atlas" on the Pro plan by walking through the wizard');
  await expect(screen.getByRole('status')).toHaveText('Created "Atlas" on the Pro plan');
});

test('act signs in with a secret credential', async ({ agent, screen }) => {
  await screen.navigate('/login');
  await agent.act('sign in with the given credentials', {
    params: { username: 'admin', password: credentials.user('admin').password },
  });
  await expect(screen.getByRole('status')).toHaveText('Welcome back, admin!');
});

test('act taps a pin painted on a canvas through the pixel tier', async ({ agent, screen }) => {
  await screen.navigate('/canvas');
  await agent.act('pick the red pin on the map');
  await expect(screen.getByRole('status')).toHaveText('picked the red pin');
});
