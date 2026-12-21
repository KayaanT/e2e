import { readFileSync } from 'node:fs';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test.describe('file round trip', () => {
  test.beforeEach(async ({ screen }) => {
    await screen.navigate('/e/file-round-trip');
  });

  test('downloads the issued voucher and verifies the same file uploaded back', async ({ screen, context }) => {
    const download = await context.waitForDownload(() => screen.getByTestId('download-button').tap());
    expect(download.suggestedFilename).toBe('voucher.txt');
    expect(readFileSync(download.path, 'utf8')).toBe('VOUCHER:WEB-5521');
    await expect(screen.getByTestId('download-status')).toHaveText('Voucher downloaded');

    await screen.getByTestId('upload-input').setInputFiles(download.path);
    await expect(screen.getByTestId('success-message')).toHaveText('Voucher verified');
  });

  test('rejects a file that is not the voucher, then accepts the issued one', async ({ screen, context }) => {
    const download = await context.waitForDownload(() => screen.getByTestId('download-button').tap());
    await screen.getByTestId('upload-input').setInputFiles('fixtures/not-the-voucher.txt');
    await expect(screen.getByTestId('error-message')).toHaveText('That is not the voucher we issued');
    await expect(screen.getByTestId('success-message')).toHaveCount(0);
    await expect(screen.getByTestId('upload-input')).toHaveValue('');
    await screen.getByTestId('upload-input').setInputFiles(download.path);
    await expect(screen.getByTestId('success-message')).toHaveText('Voucher verified');
  });
});
