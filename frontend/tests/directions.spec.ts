import { test, expect } from '@playwright/test';
import { openStudioView } from './navHelper';

test('direction review proposal decisions, escape dismiss, and import preview', async ({ page, request }) => {
  const created = await (await request.post('/api/studio/directions', {
    data: {
      title: 'Synthetic Robotics Direction',
      domain: 'Engineering',
      horizon: '2027–2032',
      vision: 'Synthetic initial vision',
    },
  })).json();
  await page.goto('/');
  await openStudioView(page, 'Strategy', 'Lab');
  await expect(page.getByRole('button', { name: /Load Autonomous Systems/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Synthetic Robotics Direction/ }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic Robotics Direction' })).toBeVisible();
  await expect(page.getByText('2027–2032', { exact: false }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Review Direction' }).click();
  const dialog = page.getByRole('dialog', { name: 'Review Direction' });
  await expect(dialog.getByRole('button', { name: 'Close Review Direction' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Review Direction' }).click();
  await dialog.getByLabel('Progress', { exact: true }).fill('Synthetic review');
  await dialog.getByLabel('Proposed vision (optional replacement)').fill('A proposed vision');
  await dialog.getByText('Propose additional strategy changes').click();
  await dialog.getByLabel('Change Secondary capabilities').check();
  await dialog.getByLabel('Proposed Secondary capabilities').fill('Synthetic capability');
  await dialog.getByRole('button', { name: 'Save review' }).click();
  await expect(page.getByText('Proposal: pending')).toBeVisible();
  await page.getByRole('button', { name: 'Reject proposal' }).click();
  await expect(page.getByText('Proposal: rejected')).toBeVisible();
  await page.getByRole('button', { name: 'Review Direction' }).click();
  await dialog.getByLabel('Proposed vision (optional replacement)').fill('An approved vision');
  await dialog.getByRole('button', { name: 'Save review' }).click();
  await page.getByRole('button', { name: 'Approve proposal' }).click();
  await expect(page.getByText('An approved vision').first()).toBeVisible();
  await page.getByText(/v2 ·/).click();
  await expect(page.getByText('Before', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Export / Import' }).click();
  const portability = page.getByRole('dialog', { name: 'Export or import Direction' });
  await page.keyboard.press('Escape');
  await expect(portability).toBeHidden();
  await page.getByRole('button', { name: 'Export / Import' }).click();
  await portability.getByLabel('Paste portable JSON').fill('{invalid');
  await portability.getByRole('button', { name: 'Preview import' }).click();
  await expect(portability.getByText('Invalid import')).toBeVisible();
  const bundle = await (await request.get(`/api/studio/directions/${created.direction.id}/export`)).json();
  await portability.getByLabel('Paste portable JSON').fill(JSON.stringify(bundle));
  await portability.getByRole('button', { name: 'Preview import' }).click();
  await expect(portability.getByRole('button', { name: 'Confirm import' })).toBeVisible();
  await portability.getByRole('button', { name: 'Confirm import' }).click();
  await expect(portability).toBeHidden();
});


test('linked course opens its canonical course', async ({ page, request }) => {
  const course = await (await request.post('/api/courses', { data: { name: 'Synthetic direction course' } })).json();
  const detail = await (await request.post('/api/studio/directions', { data: { title: 'Synthetic linked direction' } })).json();
  await request.post(`/api/studio/directions/${detail.direction.id}/links`, { data: { targetType: 'course', targetId: course.id } });
  await page.goto('/');
  await openStudioView(page, 'Strategy', 'Lab');
  await page.getByRole('button', { name: /Synthetic linked direction/ }).click();
  await page.getByRole('button', { name: 'Open course' }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic direction course', exact: true })).toBeVisible();
});

test('delete a direction from its detail view', async ({ page, request }) => {
  await request.post('/api/studio/directions', { data: { title: 'Synthetic deletable direction' } });
  await page.goto('/');
  await openStudioView(page, 'Strategy', 'Lab');
  await page.getByRole('button', { name: /Synthetic deletable direction/ }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Delete Direction' }).click();
  await expect(page.getByRole('heading', { name: 'Lab', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Synthetic deletable direction/ })).toHaveCount(0);
});
