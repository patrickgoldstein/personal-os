import { test, expect } from '@playwright/test';

test('backup opens in both themes and exports and previews a verified archive', async ({ page }) => {
  await page.goto('/');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => { localStorage.setItem('personal-os:theme', value); }, theme);
    await page.reload();
    await page.getByRole('button', { name: 'Backup', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Full-OS Backup & Restore' });
    await expect(dialog.getByText(/\d+ databases/)).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    if (theme === 'light') { await dialog.getByRole('button', { name: 'Close backup' }).click(); continue; }
    await dialog.getByLabel('Passphrase', { exact: true }).fill('correct horse battery');
    await dialog.getByLabel('Confirm passphrase').fill('correct horse battery');
    const pending = page.waitForEvent('download');
    await dialog.getByRole('button', { name: 'Download Encrypted Backup' }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toMatch(/\.posbackup$/);
    await dialog.getByRole('button', { name: 'Preview & Restore' }).click();
    await dialog.getByLabel('Backup file').setInputFiles((await download.path())!);
    await dialog.getByLabel('Passphrase', { exact: true }).fill('correct horse battery');
    await dialog.getByRole('button', { name: 'Preview Backup' }).click();
    await expect(dialog.getByText('Checksums verified')).toBeVisible();
  }
});
