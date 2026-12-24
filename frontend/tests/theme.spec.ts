import { test, expect } from '@playwright/test';
import { openStudioView } from './navHelper';

test('theme toggle is keyboard accessible and persists across reloads', async ({ page }) => {
  await page.goto('/');
  const toggle = page.getByRole('button', { name: 'Dark mode' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('personal-os:theme'))).toBe('dark');
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});

test('dark theme covers navigation, representative screens and dialogs on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const toggle = page.getByRole('button', { name: 'Dark mode' });
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(page.locator('.global-header')).toHaveCSS('background-color', 'rgb(21, 33, 49)');
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await expect(page.getByRole('heading', { name: 'Reading & Ideas' })).toBeVisible();
  const addBook = page.getByRole('button', { name: 'Add Book' });
  const contrast = await addBook.evaluate((element) => {
    const style = getComputedStyle(element);
    const luminance = (color: string) => {
      const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((v) => {
        const c = v / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
    return (values[0] + 0.05) / (values[1] + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  await addBook.click();
  const dialog = page.getByRole('dialog', { name: 'Add Book' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Title *')).toBeVisible();
  await page.keyboard.press('Escape');
  await openStudioView(page, 'Life', 'Fitness');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(toggle).toBeVisible();
});

test('reader keeps its own legible paper and night appearance in dark mode', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await page.getByRole('button', { name: 'Import Digital Book' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import Digital Book' });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'theme-fixture.md', mimeType: 'text/markdown',
    buffer: Buffer.from('# Theme Fixture\n\nA readable synthetic paragraph.'),
  });
  await dialog.getByRole('button', { name: 'Import to Bookshelf' }).click();
  await page.getByRole('dialog', { name: 'Theme Fixture study dossier' }).getByRole('button', { name: 'Open Reader' }).click();
  const reader = page.getByTestId('book-reader-shell');
  await expect(reader).toHaveClass(/is-theme-night/);
  await expect(reader.getByText('A readable synthetic paragraph.')).toBeVisible();
  await expect(reader).toHaveCSS('color', 'rgb(232, 230, 223)');
  await reader.getByRole('button', { name: /Aa/i }).click();
  await reader.getByRole('button', { name: 'Warm Paper', exact: true }).click();
  await expect(reader).toHaveClass(/is-theme-paper/);
  await expect(reader).toHaveCSS('color', 'rgb(31, 36, 48)');
});
