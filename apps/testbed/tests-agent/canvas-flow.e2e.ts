import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('act enters a ten-digit code on a keypad painted on a canvas', async ({ agent, screen }) => {
  await screen.navigate('/canvas-flow');
  await agent.act('on the drawn keypad enter the code 3141592653 digit by digit, check the display shows it, then press OK');
  await expect(screen.getByRole('status')).toHaveText('code accepted: 3141592653');
});
