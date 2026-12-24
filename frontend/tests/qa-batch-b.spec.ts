import { test, expect, type Locator } from '@playwright/test';
import { ensureLearningFixture } from './learningFixture';
import { openStudioView } from './navHelper';

async function contrastRatio(locator: Locator, bgLocator?: Locator): Promise<{ ratio: number; fgLum: number; bgLum: number; fg: string; bg: string }> {
  const fgColor = await locator.evaluate((el) => getComputedStyle(el).color);
  const bgColor = await (bgLocator ?? locator).evaluate((el) => {
    let cur: HTMLElement | null = el as HTMLElement;
    while (cur) {
      const bg = getComputedStyle(cur).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
      cur = cur.parentElement;
    }
    return 'rgb(255, 255, 255)';
  });
  const lum = (color: string) => {
    const ch = (color.match(/[\d.]+/g) || ['0', '0', '0']).slice(0, 3).map(Number).map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const fgLum = lum(fgColor);
  const bgLum = lum(bgColor);
  const [hi, lo] = [fgLum, bgLum].sort((a, b) => b - a);
  return { ratio: (hi + 0.05) / (lo + 0.05), fgLum, bgLum, fg: fgColor, bg: bgColor };
}

test.describe('v1.0 QA Fix Batch B regressions', () => {
  test('P0-2: Mobile 390x844 Fitness has zero horizontal overflow and keeps bottom nav visible and clickable in Light and Dark', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    for (const mode of ['light', 'dark'] as const) {
      if (mode === 'dark') {
        await page.getByRole('button', { name: 'Dark mode' }).click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      }
      await openStudioView(page, 'Life', 'Fitness');
      await expect(page.locator('.fit-day')).toHaveCount(7);

      const layout = await page.evaluate(() => {
        const nav = document.querySelector('nav[aria-label="Application navigation"]');
        const navRect = nav?.getBoundingClientRect();
        return {
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          navVisible: Boolean(
            navRect &&
              navRect.width > 0 &&
              navRect.height > 0 &&
              navRect.left >= 0 &&
              navRect.right <= window.innerWidth + 1 &&
              navRect.bottom <= window.innerHeight + 1,
          ),
        };
      });
      expect(layout.scrollWidth, `${mode} mode horizontal overflow`).toBeLessThanOrEqual(layout.innerWidth);
      expect(layout.navVisible, `${mode} mode bottom nav inside viewport`).toBeTruthy();

      // Confirm bottom nav remains clickable from Fitness
      const nav = page.getByRole('navigation', { name: 'Application navigation' });
      await nav.getByRole('button', { name: 'Today', exact: true }).click();
      await expect(page.locator('.today-workspace')).toBeVisible();
    }
  });

  test('P0-3, P1-4, P1-5: Resources Dark Mode setup modal & active category pill contrast + mobile capture bar no overlap', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Dark mode' }).click();
    await openStudioView(page, 'Library', 'Resources');
    await expect(page.getByRole('heading', { name: 'Resources' })).toBeVisible();

    // P1-4: Active All Categories pill readable contrast (idle & hovered)
    const allCatPill = page.locator('.res-cat-pill.is-active').first();
    await expect(allCatPill).toBeVisible();
    const pillIdle = await contrastRatio(allCatPill);
    expect(pillIdle.ratio).toBeGreaterThanOrEqual(4.5);
    await allCatPill.hover();
    const pillHover = await contrastRatio(allCatPill);
    expect(pillHover.ratio).toBeGreaterThanOrEqual(4.5);

    // P0-3: Capture & Mobile Setup modal tabs + iPhone PWA & Share Sheet dark readability
    await page.getByRole('button', { name: /Browser Clipper/i }).click();
    const modal = page.locator('.res-modal');
    await expect(modal).toBeVisible();

    const desktopTab = modal.getByRole('tab', { name: /Desktop Bookmarklet/i });
    const iphoneTab = modal.getByRole('tab', { name: /iPhone PWA/i });
    expect((await contrastRatio(desktopTab)).ratio).toBeGreaterThanOrEqual(4.5);
    expect((await contrastRatio(iphoneTab, modal.locator('.res-modal-tabs'))).ratio).toBeGreaterThanOrEqual(4.5);

    await iphoneTab.click();
    const firstStep = modal.locator('.res-setup-step').first();
    await expect(firstStep).toBeVisible();
    const stepHead = firstStep.locator('.res-setup-step-head strong');
    const stepNum = firstStep.locator('.res-setup-num');
    const stepCopy = firstStep.locator('.res-setup-copy');
    const codeBox = firstStep.locator('.res-code-box');

    const headContrast = await contrastRatio(stepHead, firstStep);
    expect(headContrast.bgLum).toBeLessThan(0.12);
    expect(headContrast.ratio).toBeGreaterThanOrEqual(7);
    expect((await contrastRatio(stepNum)).ratio).toBeGreaterThanOrEqual(4.5);
    expect((await contrastRatio(stepCopy, firstStep)).ratio).toBeGreaterThanOrEqual(4.5);
    expect((await contrastRatio(codeBox)).ratio).toBeGreaterThanOrEqual(4.5);

    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();

    // P1-5: Mobile 390px capture bar input never overlaps Details button
    await page.setViewportSize({ width: 390, height: 844 });
    const urlInput = page.locator('.res-url-input');
    const detailsBtn = page.getByRole('button', { name: 'Details', exact: true });
    await expect(urlInput).toBeVisible();
    await expect(detailsBtn).toBeVisible();
    const overlap = await page.evaluate(() => {
      const inp = document.querySelector('.res-url-input')?.getBoundingClientRect();
      const det = Array.from(document.querySelectorAll('.res-capture-top button')).find(
        (b) => b.textContent?.trim() === 'Details',
      )?.getBoundingClientRect();
      if (!inp || !det) return { ok: false, reason: 'missing' };
      const overlaps = !(
        inp.right <= det.left + 1 ||
        det.right <= inp.left + 1 ||
        inp.bottom <= det.top + 1 ||
        det.bottom <= inp.top + 1
      );
      return { ok: !overlaps, inp, det };
    });
    expect(overlap.ok).toBeTruthy();
  });

  test('P1-6, P1-7, P1-8, P2-10(1): Fitness unknown dark card + buttons + Rest tally; Meditation dark heatmap & 1 day singular', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const weekRes = await request.get('/api/fitness/week');
    const weekData = await weekRes.json();
    const today = weekData.today as string;

    // Seed an unclassified workout so .fit-session.fit-unknown renders
    const postFit = await request.post(`/api/fitness/day/${today}/workouts`, {
      data: {
        id: `${today}-unknown-qa`,
        sport: 'walk',
        title: 'Synthetic Unclassified Walk',
        intensity: 'unknown',
        duration_min: 25,
      },
    });
    expect(postFit.ok()).toBeTruthy();

    // P1-7: Confirmed Rest tally in header matches summary.rest_days and Weekly Training Balance (never counts unlogged days as rest)
    const updatedWeek = await (await request.get('/api/fitness/week')).json();
    const expectedRest = updatedWeek.summary.rest_days as number;
    const expectedActive = updatedWeek.summary.active_days as number;
    expect(expectedRest).not.toBe(7 - expectedActive);

    // Ensure Meditation receives deterministic 1-day streak & 28-day heatmap session regardless of prior tests
    const calendar28 = Array.from({ length: 28 }, (_, i) => {
      const d = new Date(`${today}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - (27 - i));
      const iso = d.toISOString().slice(0, 10);
      return { day: iso, seconds: i === 27 ? 900 : 0 };
    });
    await page.route('**/api/life/meditation', async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          json: {
            today,
            entries: [
              {
                id: 9991,
                day: today,
                seconds: 900,
                technique: 'Breath awareness',
                notes: 'Synthetic quiet sit',
                tags: 'focus',
                before: 3,
                after: 4,
              },
            ],
            streak: 1,
            longest: 1,
            month_sessions: 1,
            month_seconds: 900,
            calendar: calendar28,
          },
        });
        return;
      }
      await route.continue();
    });

    await page.goto('/');
    await page.getByRole('button', { name: 'Dark mode' }).click();
    await openStudioView(page, 'Life', 'Fitness');

    const weeklyTally = page.getByTestId('weekly-tally');
    await expect(weeklyTally).toContainText(`Rest: ${expectedRest}`);
    await expect(page.locator('.fit-metrics')).toContainText(`Rest${expectedRest}Confirmed rest days`);

    // P1-6: .fit-session.fit-unknown dark surface + readable contrast
    const unknownCard = page.locator('.fit-session.fit-unknown').first();
    await expect(unknownCard).toBeVisible();
    const unknownContrast = await contrastRatio(unknownCard.locator('.fit-session-main'), unknownCard);
    expect(unknownContrast.bgLum).toBeLessThan(0.15);
    expect(unknownContrast.ratio).toBeGreaterThanOrEqual(4.5);

    // P1-6: Primary mint buttons (+ Log Workout & Save workout) contrast in Dark Mode
    const logBtn = page.getByRole('button', { name: '+ Log Workout' });
    expect((await contrastRatio(logBtn)).ratio).toBeGreaterThanOrEqual(4.5);
    await logBtn.click();
    const saveBtn = page.getByRole('dialog', { name: 'Log workout' }).getByRole('button', { name: 'Save workout' });
    await expect(saveBtn).toBeVisible();
    expect((await contrastRatio(saveBtn)).ratio).toBeGreaterThanOrEqual(4.5);
    await page.keyboard.press('Escape');

    // P1-8 & P2-10(1): Meditation dark contrast, luminous heatmap tile, and singular "1 day"
    await openStudioView(page, 'Life', 'Meditation');
    const medHeading = page.locator('.meditation-hero h1');
    await expect(medHeading).toBeVisible();
    expect((await contrastRatio(medHeading)).ratio).toBeGreaterThanOrEqual(4.5);

    const inactivePreset = page.locator('.meditation-presets button.secondary').first();
    expect((await contrastRatio(inactivePreset)).ratio).toBeGreaterThanOrEqual(4.5);

    await expect(page.locator('.meditation-stats')).toContainText('1 day');
    await expect(page.locator('.meditation-stats')).not.toContainText('1 days');
    await expect(page.locator('.meditation-page')).toContainText('Longest streak: 1 day');
    await expect(page.locator('.meditation-page')).not.toContainText('Longest streak: 1 days');

    const heatmapColors = await page.evaluate(() => {
      const empty = document.querySelector('.meditation-heatmap .meditation-tile.level-0');
      const active = document.querySelector('.meditation-heatmap .meditation-tile.has-session');
      return {
        emptyBg: empty ? getComputedStyle(empty).backgroundColor : '',
        activeBg: active ? getComputedStyle(active).backgroundColor : '',
      };
    });
    expect(heatmapColors.activeBg).toBeTruthy();
    expect(heatmapColors.activeBg).not.toBe(heatmapColors.emptyBg);
    const activeRgb = (heatmapColors.activeBg.match(/\d+/g) || ['0', '0', '0']).map(Number);
    expect(activeRgb[1]).toBeGreaterThan(activeRgb[0] + 15);
  });

  test('P1-3, P1-10, P1-14: Continuous Learning dark nodes & mobile legend + active subtab hover + mobile Today invest pill', async ({ page, request }) => {
    await ensureLearningFixture(request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Dark mode' }).click();

    // P1-3: Continuous Learning Map dark node fills & title legibility
    await openStudioView(page, 'Learn', 'Continuous Learning');
    const nodeCard = page.locator('.learning-map-node .concept-map-node-card').first();
    await expect(nodeCard).toBeVisible();
    const mapColors = await page.evaluate(() => {
      const card = document.querySelector('.learning-map-node .concept-map-node-card');
      const title = document.querySelector('.learning-map-node .concept-map-node-title');
      const lum = (color: string) => {
        const ch = (color.match(/[\d.]+/g) || ['0', '0', '0']).slice(0, 3).map(Number).map((v) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
      };
      const fill = card ? getComputedStyle(card).fill : '';
      const titleFill = title ? getComputedStyle(title).fill : '';
      return { fill, titleFill, fillLum: lum(fill), titleLum: lum(titleFill) };
    });
    expect(mapColors.fillLum).toBeLessThan(0.15);
    expect(mapColors.titleLum).toBeGreaterThan(0.7);

    // P1-3: Mobile 390px legend cleanly docked above canvas (no overlap with top node)
    await page.setViewportSize({ width: 390, height: 844 });
    const legendClear = await page.evaluate(() => {
      const bar = document.querySelector('.learning-map-floating-bar')?.getBoundingClientRect();
      const canvas = document.querySelector('.learning-map-canvas-wrap')?.getBoundingClientRect();
      return Boolean(bar && canvas && bar.bottom <= canvas.top + 1);
    });
    expect(legendClear).toBeTruthy();

    // P1-10: Active sub-tab dark-mode contrast on hover (Reading & Ideas + Investing)
    await page.setViewportSize({ width: 1440, height: 900 });
    await openStudioView(page, 'Library', 'Reading & Ideas');
    const sparksTab = page.locator('.st-subtab', { hasText: /Sparks/i }).first();
    await sparksTab.click();
    await expect(sparksTab).toHaveClass(/is-active/);
    await sparksTab.hover();
    await expect.poll(async () => (await contrastRatio(sparksTab)).ratio).toBeGreaterThanOrEqual(4.5);

    await openStudioView(page, 'Strategy', 'Investing');
    const portfolioTab = page.locator('.inv nav button', { hasText: 'Portfolio' });
    await portfolioTab.click();
    await expect(portfolioTab).toHaveAttribute('aria-pressed', 'true');
    await portfolioTab.hover();
    await expect.poll(async () => (await contrastRatio(portfolioTab)).ratio).toBeGreaterThanOrEqual(4.5);

    // P1-14: Mobile Dark Mode Today .invest-today keeps calm dark surface (never lavender)
    await page.setViewportSize({ width: 390, height: 844 });
    await openStudioView(page, 'Today');
    const investPill = page.locator('button.invest-today');
    await expect(investPill).toBeVisible();
    await expect.poll(async () => (await contrastRatio(investPill)).bgLum).toBeLessThan(0.15);
    await expect.poll(async () => (await contrastRatio(investPill)).ratio).toBeGreaterThanOrEqual(4.5);
    await investPill.hover();
    await expect.poll(async () => (await contrastRatio(investPill)).bg).not.toBe('rgb(208, 213, 255)');
    await expect.poll(async () => (await contrastRatio(investPill)).bgLum).toBeLessThan(0.15);
    await expect.poll(async () => (await contrastRatio(investPill)).ratio).toBeGreaterThanOrEqual(4.5);
  });
});
