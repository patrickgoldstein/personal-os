import { test, expect } from '@playwright/test';
import { openStudioView } from './navHelper';

const day = { day: '2026-12-23', sleep_seconds: 27720, sleep_score: 84, sleep_deep_sec: 3600, sleep_rem_sec: 6000, sleep_light_sec: 16000, sleep_awake_sec: 2000, sleep_start_iso: '2026-12-23T03:00:00Z', sleep_end_iso: '2026-12-23T11:00:00Z', body_battery_wake: 88, body_battery_high: 90, body_battery_low: 30, body_battery_charged: 62, body_battery_drained: 34, resting_hr: 52, hrv_overnight_ms: 65, hrv_status: 'BALANCED', stress_avg: 22 };

for (const theme of ['light', 'dark']) {
  test(`Garmin MFA, recovery trends and pulse in ${theme} mode`, async ({ page }) => {
    let connected = false;
    await page.route('**/api/fitness/readiness-load**', async route => route.fulfill({ json: { days: [
      { day: '2026-12-22', training: { status: 'workouts', total_minutes: 30, strength_count: 1, zone_seconds: [300, 600, 300, 0, 0], workouts: [{ title: 'Synthetic run', sport: 'run' }] }, recovery: null },
      { day: '2026-12-23', training: null, recovery: day },
    ], weeks: [], insights: [] } }));
    await page.route('**/api/garmin/**', async route => {
      const url = new URL(route.request().url());
      let json: unknown;
      if (url.pathname.endsWith('/connect/mfa')) { connected = true; json = { status: 'connected' }; }
      else if (url.pathname.endsWith('/connect')) json = { status: 'mfa_required', mfa_session_id: 'synthetic-session' };
      else if (url.pathname.endsWith('/status')) json = { connected, display_name: connected ? 'Synthetic' : null, auto_sync_enabled: false, last_sync_at: null, last_sync_error: null };
      else if (url.pathname.endsWith('/recovery')) json = { connected, latest: day, days: [day], summary: {} };
      else if (url.pathname.endsWith('/sync')) json = { ok: true, days_synced: 14, workouts: { new: 3, enriched: 1, updated: 0, ambiguous: 0 } };
      else json = { ok: true };
      await route.fulfill({ json });
    });
    await page.route('**/api/life/today-summary**', async route => {
      const response = await route.fetch(); const json = await response.json(); json.recovery = day;
      await route.fulfill({ response, json });
    });
    await page.route('**/api/weekly-review/current**', async route => {
      const response = await route.fetch(); const json = await response.json();
      json.signals.fitness.recovery = { avg_sleep_hours: 7.7, avg_sleep_score: 84, avg_body_battery_wake: 88, days_logged: 4 };
      await route.fulfill({ response, json });
    });
    await page.goto('/');
    if (theme === 'dark') await page.getByRole('button', { name: 'Dark mode' }).click();
    await expect(page.getByLabel('Morning Readiness')).toContainText('7h 42m');
    await page.getByLabel('Morning Readiness').getByRole('button', { name: 'Recovery' }).click();
    await expect(page.getByRole('heading', { name: 'Recovery', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Connect Garmin' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    // Escape key dismisses Connect Garmin modal (P2-2)
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Connect Garmin' }).click();
    await expect(dialog).toBeVisible();
    if (theme === 'dark') await expect(dialog).toHaveCSS('background-color', 'rgb(32, 43, 42)');
    await dialog.getByLabel('Email').fill('synthetic@example.test');
    await dialog.getByLabel('Password').fill('synthetic-password');
    await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
    await dialog.getByLabel('Verification code').fill('123456');
    await dialog.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByText('Connected as Synthetic')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Readiness × Training Load' })).toBeVisible();
    // P1-13: dark mode legend contrast + rotated date labels clear of bars + 7h/8h labels outside bars
    const chartCheck = await page.evaluate(() => {
      const lum = (color: string) => {
        const ch = (color.match(/[\d.]+/g) || ['0', '0', '0']).slice(0, 3).map(Number).map((v) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
      };
      const legend = document.querySelector('.load-legend') as HTMLElement | null;
      const card = legend?.closest('.garmin-card') as HTMLElement | null;
      const fg = legend ? lum(getComputedStyle(legend).color) : 0;
      const bg = card ? lum(getComputedStyle(card).backgroundColor) : 0;
      const [hi, lo] = [fg, bg].sort((a, b) => b - a);
      const legendContrast = (hi + 0.05) / (lo + 0.05);
      const rec = document.querySelector('.load-column .load-recovery')?.getBoundingClientRect();
      const dateLbl = document.querySelector('.load-column small')?.getBoundingClientRect();
      const refSeven = document.querySelector('.garmin-ref.seven span')?.getBoundingClientRect();
      const firstSleepCol = document.querySelector('.garmin-chart.has-refs .garmin-column')?.getBoundingClientRect();
      return {
        legendContrast,
        dateGap: rec && dateLbl ? dateLbl.top - rec.bottom : -1,
        refClearsBar: Boolean(refSeven && firstSleepCol && refSeven.right <= firstSleepCol.left + 2),
      };
    });
    expect(chartCheck.legendContrast).toBeGreaterThanOrEqual(4.5);
    expect(chartCheck.dateGap).toBeGreaterThanOrEqual(4);
    expect(chartCheck.refClearsBar).toBeTruthy();
    await page.getByLabel('Training and recovery 2026-12-22').hover();
    await expect(page.getByRole('tooltip')).toContainText('Synthetic run');
    await expect(page.getByRole('tooltip')).toContainText('Next morning: sleep 7h 42m · Body Battery 88');
    await page.getByRole('button', { name: 'Manage Garmin' }).click();
    await expect(page.getByLabel('Sync Workouts & HR Zones')).toBeChecked();
    await page.getByRole('dialog').getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByRole('dialog').getByRole('status')).toContainText('14 recovery days · 4 workouts (3 new, 1 enriched');
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByLabel('Sleep duration and score trend')).toBeVisible();
    await expect(page.getByLabel('Body Battery range and resting heart rate trend')).toBeVisible();
    await page.getByRole('button', { name: '30 days' }).click();
    await expect(page.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('heading', { name: 'Daily recovery' })).toBeVisible();
    await openStudioView(page, 'Today');
    await page.getByRole('tab', { name: 'Weekly Review' }).click();
    await expect(page.locator('.weekly-card').filter({ hasText: 'Fitness & Meditation' })).toContainText('Morning Body Battery 88');
  });
}
