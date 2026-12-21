import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('scrolls the feed until the Golden Ticket loads, then claims it', async ({ screen }) => {
  await screen.navigate('/e/infinite-scroll');
  const feed = screen.getByTestId('feed');
  await expect(feed.getByTestId('feed-item')).toHaveCount(20);
  const claim = screen.getByRole('button', 'Claim');
  await feed.scrollUntilVisible(claim);
  await expect(feed.getByText('Golden Ticket')).toBeVisible();
  await claim.tap();
  await expect(screen.getByTestId('success-message')).toHaveText('Golden Ticket claimed');
});
