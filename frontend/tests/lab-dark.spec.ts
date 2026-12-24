import { expect, test, type Locator } from '@playwright/test';
import { openStudioView } from './navHelper';

async function expectDarkSurface(surface: Locator) {
  await expect(surface).toBeVisible();
  const result = await surface.evaluate((element) => {
    const style = getComputedStyle(element);
    const luminance = (color: string) => {
      const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
    };
    const background = luminance(style.backgroundColor);
    const foreground = luminance(style.color);
    return { background, contrast: (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05) };
  });
  expect(result.background).toBeLessThan(0.1);
  expect(result.contrast).toBeGreaterThanOrEqual(4.5);
}

test('Lab entry forms and detail surfaces remain readable in dark mode', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await openStudioView(page, 'Strategy', 'Lab');
  await page.getByRole('button', { name: 'New Lab Entry' }).click();
  const directionForm = page.getByRole('dialog', { name: 'New Lab Entry' });
  await directionForm.getByRole('button', { name: 'Direction', exact: true }).click();
  await expectDarkSurface(directionForm);
  await expectDarkSurface(directionForm.getByLabel('Title *'));
  await directionForm.getByRole('button', { name: 'Cancel' }).click();
  for (const kind of ['Decision', 'Experiment', 'Idea']) {
    await page.getByRole('button', { name: 'New Lab Entry' }).click();
    const dialog = page.getByRole('dialog', { name: 'New Lab Entry' });
    await dialog.getByRole('button', { name: kind, exact: true }).click();
    await expectDarkSurface(dialog);
    await expectDarkSurface(dialog.getByLabel('Title *'));
    await dialog.getByLabel('Title *').fill(`Synthetic dark ${kind}`);
    await dialog.getByRole('button', { name: `Create ${kind}` }).click();
    await expect(page.getByLabel('Entry title')).toHaveValue(`Synthetic dark ${kind}`);
    await expectDarkSurface(page.locator('.st-card').first());
    await page.getByRole('button', { name: 'Back to Lab Dashboard' }).click();
  }
});

test('Direction detail, edit, review, import and diffs remain readable in dark mode', async ({ page, request }) => {
  await request.post('/api/studio/directions', { data: { title: 'Synthetic dark direction' } });
  await page.goto('/');
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await openStudioView(page, 'Strategy', 'Lab');
  await page.getByRole('button', { name: /Synthetic dark direction/ }).click();
  await expectDarkSurface(page.locator('.direction-view header'));
  await expectDarkSurface(page.locator('.direction-view section').first());
  await page.getByRole('button', { name: 'Edit Strategy' }).click();
  await expectDarkSurface(page.getByLabel('Vision', { exact: true }));
  await page.getByRole('button', { name: 'Cancel edit' }).click();
  await page.getByRole('button', { name: 'Review Direction' }).click();
  const review = page.getByRole('dialog', { name: 'Review Direction' });
  await expectDarkSurface(review);
  await expectDarkSurface(review.getByLabel('Progress', { exact: true }));
  await review.getByLabel('Proposed vision (optional replacement)').fill('Synthetic proposed vision');
  await review.getByRole('button', { name: 'Save review' }).click();
  await expect(page.getByText('Synthetic proposed vision')).toBeVisible();
  await expectDarkSurface(page.locator('.direction-view section').last());
  await page.getByRole('button', { name: 'Export / Import' }).click();
  const portability = page.getByRole('dialog', { name: 'Export or import Direction' });
  await expectDarkSurface(portability);
  await expectDarkSurface(portability.getByLabel('Paste portable JSON'));
});
