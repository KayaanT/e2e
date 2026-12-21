import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('act walks an eight-screen wizard painted on a canvas', async ({ agent, screen }) => {
  await screen.navigate('/canvas-wizard');
  await agent.act('complete all eight steps of the drawn wizard: on each screen tap the shape its instruction names, then tap Next');
  await expect(screen.getByRole('status')).toHaveText('wizard done: ok,ok,ok,ok,ok,ok,ok,ok');
});
