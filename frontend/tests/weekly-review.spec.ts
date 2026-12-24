import { test, expect } from '@playwright/test';

test('complete a weekly review, check priorities and read history in dark mode', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Weekly Review' }).click();
  for (const name of ['Fitness & Meditation', 'Learn & Library', 'People & Life Admin', 'Strategy: Lab & Investing']) {
    await expect(page.getByRole('heading', { name })).toBeVisible();
  }
  await page.getByLabel('What went well (Wins)').fill('A meaningful week');
  await page.getByLabel('What slipped / Lessons').fill('Leave more room');
  await page.getByLabel('One adjustment for next week').fill('Plan a little less');
  await page.getByPlaceholder('Priority 1').fill('Finish the synthetic milestone');
  await page.getByLabel('Priority 1 pillar').selectOption('Learn');
  await page.getByRole('button', { name: 'Complete Weekly Review' }).click();
  await expect(page.getByRole('status')).toContainText('Weekly review complete');
  await page.getByRole('tab', { name: 'Daily', exact: true }).click();
  const card = page.locator('.weekly-priorities');
  await expect(card).toContainText('Finish the synthetic milestone');
  await card.getByRole('checkbox').check();
  await expect(card.getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await page.getByRole('tab', { name: 'Weekly Review' }).click();
  const options = page.getByLabel('Review history');
  await options.selectOption({ index: 1 });
  await expect(page.getByText('A meaningful week')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  const contrast = await page.locator('.weekly-card').first().evaluate(el => {
    const style = getComputedStyle(el);
    const luminance = (value: string) => {
      const rgb = value.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(v => { const c = v / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
    };
    const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
    return (values[0] + .05) / (values[1] + .05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
});
