import { test, expect } from '@playwright/test';
import { openStudioView } from './navHelper';

test('synthesis opens the cited book passage', async ({ page, context }) => {
  const generator = await context.newPage();
  await generator.setContent('<p>Synthetic first page</p><p style="break-before:page">Synthetic second page</p>');
  const pdf = await generator.pdf(); await generator.close();
  const imported = await page.request.post('/api/books/import-file', { multipart: { title: 'Synthetic synthesis book', file: { name: 'book.pdf', mimeType: 'application/pdf', buffer: pdf } } });
  expect(imported.ok()).toBeTruthy(); const book = await imported.json();
  const highlight = await page.request.post('/api/studio/highlights', { data: { bookId: book.id, quote: 'Unique orchid synthesis passage', locatorType: 'pdf_page', locatorValue: JSON.stringify({ page: 2 }), locatorLabel: 'Page 2' } });
  expect(highlight.ok()).toBeTruthy();
  await page.goto('/'); await openStudioView(page, 'Library', 'Synthesize');
  await page.getByLabel('Topic or question').fill('Unique orchid synthesis passage');
  await page.getByRole('button', { name: 'Synthesize', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Key Takeaways' })).toBeVisible();
  await page.getByRole('button', { name: /\[S\d+\] Unique orchid synthesis passage/ }).first().click();
  await expect(page.getByTestId('book-reader-shell').getByTestId('book-reader-progress')).toContainText('Page 2 of 2');
  await page.request.delete(`/api/studio/books/${book.id}`);
});

for (const theme of ['light', 'dark']) {
  test(`catch-up prep in ${theme}`, async ({ page }) => {
    const personResponse = await page.request.post('/api/studio/people', { data: { name: `Synthetic ${theme} Person`, company: 'Orchid', askAboutNext: 'Orchid projects' } });
    const person = await personResponse.json();
    await page.request.post(`/api/studio/people/${person.id}/interactions`, { data: { date: '2026-01-01', channel: 'coffee', summary: 'Talked about projects', followUp: 'Send notes', nextAskAbout: 'Orchid projects' } });
    await page.addInitScript(value => localStorage.setItem('personal-os:theme', value), theme);
    await page.goto('/'); await openStudioView(page, 'Life', 'People');
    await page.getByText(`Synthetic ${theme} Person`, { exact: true }).first().click();
    await page.getByRole('button', { name: 'Catch-Up Prep' }).click();
    const dialog = page.getByRole('dialog', { name: 'Catch-Up Prep' });
    await expect(dialog.getByText('Send notes')).toBeVisible();
    await expect(dialog.getByText('Orchid projects')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Copy Brief' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.request.delete(`/api/studio/people/${person.id}`);
  });
}
