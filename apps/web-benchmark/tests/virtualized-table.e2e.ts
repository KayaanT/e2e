import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

const SCROLL_TIMEOUT_MS = 140_000;

test(
  'scrolls the windowed table to the Golden Row and claims it',
  { timeout: SCROLL_TIMEOUT_MS + 30_000 },
  async ({ screen }) => {
    await screen.navigate('/e/virtualized-table');
    const viewport = screen.getByTestId('table-viewport');
    const rows = viewport.getByTestId('table-row');
    const claim = screen.getByRole('button', 'Claim');
    await expect(rows.first()).toHaveText('Row 1');
    await expect(claim).toBeHidden();

    await viewport.scrollUntilVisible(claim, { timeout: SCROLL_TIMEOUT_MS });

    await expect(rows.filter({ hasText: 'Golden Row' })).toHaveText(/^Row 4322/);
    await expect(rows.filter({ hasText: 'Row 1' })).toHaveCount(0);
    await claim.tap();
    await expect(screen.getByTestId('success-message')).toHaveText('Golden Row claimed');
  },
);
