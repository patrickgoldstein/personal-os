import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { openStudioView } from './navHelper';

let backup: Buffer;
let previousMode: Buffer | null;
const modePath = process.env.PERSONAL_OS_E2E_MODE_PATH!;

test.beforeEach(async ({ request }) => {
  previousMode = existsSync(modePath) ? readFileSync(modePath) : null;
  const response = await request.post('/api/system/backup/export', { data: { passphrase: 'synthetic qa passphrase' } });
  expect(response.ok()).toBeTruthy();
  backup = await response.body();
  const seeded = await request.post('/api/system/load-demo-data', { data: { confirm: true } });
  expect(seeded.ok(), await seeded.text()).toBeTruthy();
});

test.afterEach(async ({ request }) => {
  const response = await request.post('/api/system/backup/restore', {
    multipart: {
      file: { name: 'fixture.posbackup', mimeType: 'application/octet-stream', buffer: backup },
      passphrase: 'synthetic qa passphrase',
      confirm: 'true',
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  if (previousMode) writeFileSync(modePath, previousMode);
  else if (existsSync(modePath)) unlinkSync(modePath);
});

test('QA Batch A: core shell, checkboxes, courses, tutor, modals, search, synthesis, and demo data', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem('personal-os:theme', 'light');
    sessionStorage.removeItem('personal-os:demo-dismissed');
  });
  await page.reload();

  // P2-1: Backup header label font-size is normal (not 19px)
  const backupFontSize = await page
    .locator('.global-header button[aria-label="Backup"] .theme-toggle-label')
    .evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  expect(backupFontSize).toBeLessThanOrEqual(15);

  // P1-1: Checkboxes in Today Top 3 have computed width < 30px
  const todayCheckboxWidths = await page.locator('.weekly-priorities input[type="checkbox"]').evaluateAll(
    els => els.map(el => el.getBoundingClientRect().width),
  );
  expect(todayCheckboxWidths.length).toBeGreaterThan(0);
  for (const w of todayCheckboxWidths) expect(w).toBeLessThan(30);

  // P2-5: Demo Morning Readiness renders non-empty sleep stages & HRV
  const morning = page.getByLabel('Morning Readiness');
  await expect(morning).toBeVisible();
  await expect(morning.locator('.garmin-stages span')).toHaveCount(4);
  await expect(morning).not.toContainText('Deep —');
  await expect(morning).not.toContainText('HRV —');

  // P2-2 & P1-1: Backup modal checkboxes < 30px and Escape closes modal
  await page.getByRole('button', { name: 'Backup', exact: true }).click();
  const backupDialog = page.getByRole('dialog', { name: 'Full-OS Backup & Restore' });
  await expect(backupDialog).toBeVisible();
  const backupCbWidths = await backupDialog.locator('input[type="checkbox"]').evaluateAll(
    els => els.map(el => el.getBoundingClientRect().width),
  );
  expect(backupCbWidths.length).toBeGreaterThan(0);
  for (const w of backupCbWidths) expect(w).toBeLessThan(30);
  await page.keyboard.press('Escape');
  await expect(backupDialog).toBeHidden();

  // P1-12 & P1-15: Courses initial Course Home shows visible module buttons & Tutor light selects + non-clipped footer
  await openStudioView(page, 'Learn', 'Courses');
  const courseHomeModules = page.locator('button.course-home-module');
  await expect(courseHomeModules.first()).toBeVisible();
  await expect(page.getByText('Select a course to begin')).toHaveCount(0);
  const modColors = await courseHomeModules.first().evaluate(el => {
    const cs = getComputedStyle(el);
    return { color: cs.color, bg: cs.backgroundColor };
  });
  expect(modColors.color).not.toBe(modColors.bg);

  // Click first module so Tutor shows context + selects + AI notice
  await courseHomeModules.first().click();
  const tutorSelects = page.locator('.tutor-sidebar select');
  await expect(tutorSelects.first()).toBeVisible();
  const selectBgs = await tutorSelects.evaluateAll(els =>
    els.map(el => {
      const m = getComputedStyle(el).backgroundColor.match(/\d+/g)?.map(Number) || [0, 0, 0];
      return (m[0] + m[1] + m[2]) / 3;
    }),
  );
  // In Light Mode, average RGB channel of select background must be bright (not dark navy ~40-50)
  for (const lum of selectBgs) expect(lum).toBeGreaterThan(180);

  // Tutor footer notice must be visible and sit inside the viewport without clipping
  const tutorPrivacy = page.locator('.tutor-sidebar .tutor-privacy');
  await expect(tutorPrivacy).toBeVisible();
  const box = await tutorPrivacy.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y + box!.height).toBeLessThanOrEqual(900);

  // P0-1 & P2-3: Lab has no owner baseline button; Direction detail & portability buttons are styled and spaced
  await openStudioView(page, 'Strategy', 'Lab');
  await expect(page.getByRole('button', { name: /Load Autonomous Systems/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Robotics and Embodied Systems Lead/ }).first().click();
  await expect(page.getByRole('button', { name: 'Review Direction' })).toBeVisible();
  const reviewBtnPad = await page.getByRole('button', { name: 'Review Direction' }).evaluate(
    el => parseFloat(getComputedStyle(el).paddingLeft),
  );
  expect(reviewBtnPad).toBeGreaterThanOrEqual(8);
  await page.getByRole('button', { name: 'Export / Import' }).click();
  const portDialog = page.getByRole('dialog', { name: 'Export or import Direction' });
  const previewBox = await portDialog.getByRole('button', { name: 'Preview import' }).boundingBox();
  const closeBox = await portDialog.getByRole('button', { name: 'Close', exact: true }).boundingBox();
  expect(previewBox).not.toBeNull();
  expect(closeBox).not.toBeNull();
  expect(closeBox!.y).toBeGreaterThan(previewBox!.y);
  await page.keyboard.press('Escape');
  await expect(portDialog).toBeHidden();

  // P2-5: Investing Demo Overview, Decisions, Portfolio are populated
  await openStudioView(page, 'Strategy', 'Investing');
  await expect(page.getByText('No market regime recorded.')).toHaveCount(0);
  await expect(page.getByText('No decisions recorded.')).toHaveCount(0);
  await page.getByRole('button', { name: 'Portfolio', exact: true }).click();
  await expect(page.getByText('No confirmed holdings yet.')).toHaveCount(0);
  await expect(page.getByText('DEMO1').first()).toBeVisible();

  // P1-9: /api/search returns clean milestone titles without raw JSON brackets/braces
  const searchResp = await page.request.get('/api/search?q=Prototype&types=lab');
  expect(searchResp.ok()).toBeTruthy();
  const searchJson = await searchResp.json();
  const labItems = searchJson.groups.find((g: { type: string }) => g.type === 'lab')?.items || [];
  expect(labItems.length).toBeGreaterThan(0);
  for (const item of labItems) {
    expect(item.snippet).not.toContain('{');
    expect(item.snippet).not.toContain('[');
  }

  // P2-4: Demo Sparks linked to file-less books hide "Jump to passage"
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await page.getByRole('tab', { name: /Sparks & Commonplace/ }).click();
  await expect(page.getByRole('button', { name: 'Jump to passage' })).toHaveCount(0);

  // P1-2: Book Reader does NOT slice the global header under Demo Banner and preserves zero vertical scroll
  const generator = await context.newPage();
  await generator.setContent('<p>Synthetic QA page one</p><p style="break-before:page">Synthetic QA page two</p>');
  const pdf = await generator.pdf();
  await generator.close();
  const imported = await page.request.post('/api/books/import-file', {
    multipart: {
      title: 'QA Demo Offset Book',
      file: { name: 'qa-offset.pdf', mimeType: 'application/pdf', buffer: pdf },
    },
  });
  expect(imported.ok()).toBeTruthy();
  await page.reload();
  await openStudioView(page, 'Library', 'Reading & Ideas');
  await expect(page.getByLabel('Demo mode')).toBeVisible();
  await page.getByText('QA Demo Offset Book').first().click();
  await page.getByRole('button', { name: /Read now|Open Reader|Continue reading/i }).first().click();
  const readerShell = page.getByTestId('book-reader-shell');
  await expect(readerShell).toBeVisible();
  const headerBox = await page.locator('.global-header').boundingBox();
  const readerBox = await readerShell.boundingBox();
  expect(headerBox).not.toBeNull();
  expect(readerBox).not.toBeNull();
  expect(readerBox!.y).toBeGreaterThanOrEqual(headerBox!.y + headerBox!.height - 1);
  // Zero vertical scroll in PDF Single Page mode
  const pdfScroll = readerShell.locator('.br-pdf-scroll');
  await expect(pdfScroll).toBeVisible();
  await expect
    .poll(() => pdfScroll.evaluate(el => el.scrollHeight <= el.clientHeight + 1))
    .toBe(true);
  await page.keyboard.press('Escape');

  // P2-10(2) & P1-1: Synthesize checkboxes < 30px, subtle history rows, no consecutive duplicates
  await openStudioView(page, 'Library', 'Synthesize');
  const synCbWidths = await page.locator('.syn-filters input[type="checkbox"]').evaluateAll(
    els => els.map(el => el.getBoundingClientRect().width),
  );
  for (const w of synCbWidths) expect(w).toBeLessThan(30);
  await page.getByLabel('Topic or question').fill('Uncertainty in robotics');
  await page.getByRole('button', { name: 'Synthesize', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Key Takeaways' })).toBeVisible();
  const countAfterFirst = await page.locator('.syn-history').count();
  await page.getByRole('button', { name: 'Synthesize', exact: true }).click();
  await page.waitForTimeout(300);
  expect(await page.locator('.syn-history').count()).toBe(countAfterFirst);

  // P2-2: People Catch-Up Prep closes on Escape
  await openStudioView(page, 'Life', 'People');
  await page.getByText('Morgan Vale', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Catch-Up Prep' }).click();
  const prepDialog = page.getByRole('dialog', { name: 'Catch-Up Prep' });
  await expect(prepDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(prepDialog).toBeHidden();

  // P1-11: Dark mode header "• Local" indicator is legible (light text on dark header)
  await page.getByRole('button', { name: 'Dark mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const localColor = await page.locator('.local-indicator .local-indicator-text').evaluate(el => {
    const m = getComputedStyle(el).color.match(/\d+/g)?.map(Number) || [0, 0, 0];
    return (m[0] + m[1] + m[2]) / 3;
  });
  expect(localColor).toBeGreaterThan(140);

  // P2-8: Cmd+K search shows single Clear button cleanly
  await page.getByRole('button', { name: /Search/ }).click();
  const palette = page.getByRole('dialog', { name: 'Global search' });
  await palette.getByRole('searchbox').fill('Robotics');
  await expect(palette.getByRole('button', { name: 'Clear search' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
});
