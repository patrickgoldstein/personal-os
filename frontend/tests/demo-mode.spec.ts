import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';

let backup: Buffer;
let previousMode: Buffer | null;
const modePath = process.env.PERSONAL_OS_E2E_MODE_PATH!;
test.beforeEach(async ({ request }) => {
  previousMode = existsSync(modePath) ? readFileSync(modePath) : null;
  const response = await request.post('/api/system/backup/export', { data: { passphrase: 'synthetic e2e passphrase' } });
  expect(response.ok()).toBeTruthy();
  backup = await response.body();
});
test.afterEach(async ({ request }) => {
  const response = await request.post('/api/system/backup/restore', { multipart: {
    file: { name: 'fixture.posbackup', mimeType: 'application/octet-stream', buffer: backup },
    passphrase: 'synthetic e2e passphrase', confirm: 'true',
  } });
  expect(response.ok(), await response.text()).toBeTruthy();
  if (previousMode) writeFileSync(modePath, previousMode);
  else if (existsSync(modePath)) unlinkSync(modePath);
});

for (const theme of ['light', 'dark']) {
  test(`fictional workspace can be cleared and reloaded in ${theme} mode`, async ({ page, request }) => {
    const seeded = await request.post('/api/system/load-demo-data', { data: { confirm: true } });
    expect(seeded.ok()).toBeTruthy();
    await page.goto('/');
    await page.evaluate(value => { localStorage.setItem('personal-os:theme', value); sessionStorage.removeItem('personal-os:demo-dismissed'); }, theme);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const banner = page.getByLabel('Demo mode');
    await expect(banner).toContainText('Alex Rivera');
    await banner.getByRole('button', { name: 'Start Fresh' }).click();
    const dialog = page.getByRole('dialog', { name: 'Full-OS Backup & Restore' });
    await expect(dialog.getByText('Demo Mode', { exact: true })).toBeVisible();
    await dialog.getByLabel('Type CLEAR to confirm').fill('CLEAR');
    await dialog.getByRole('button', { name: 'Start Fresh (Clear All Data)' }).click();
    await expect(dialog.getByRole('status')).toContainText('Safety snapshot:');
    await dialog.getByRole('button', { name: 'Reload Workspace' }).click();
    await expect(page.getByLabel('Demo mode')).toHaveCount(0);
    await page.getByRole('button', { name: 'Backup', exact: true }).click();
    await dialog.getByRole('button', { name: 'Demo & Reset' }).click();
    await expect(dialog.getByText('Clean Slate', { exact: true })).toBeVisible();
    await dialog.getByLabel('I understand this replaces the current workspace').check();
    await dialog.getByRole('button', { name: 'Load Fictional Demo Data' }).click();
    await expect(dialog.getByRole('status')).toContainText('Demo loaded');
    await dialog.getByRole('button', { name: 'Reload Workspace' }).click();
    await expect(page.getByLabel('Demo mode')).toBeVisible();
  });
}
