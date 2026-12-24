import { test, expect } from '@playwright/test';
import { openStudioView } from './navHelper';

function shiftIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

test.describe('Fitness Studio end-to-end', () => {
  test('full workout logging, non-jumping slide-over drawer, JSON import, targets, trends, heatmap, Today sync & Cmd+K deep-link', async ({
    page,
  }) => {
    await page.goto('/');

    // Fetch backend's current week & today in browser timezone for timezone-safe test dates
    const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York');
    const initialRes = await page.request.get('/api/fitness/week', {
      headers: { 'X-Timezone': tz },
    });
    expect(initialRes.ok()).toBeTruthy();
    const initialData = await initialRes.json();
    const today: string = initialData.today;
    const currentWeek: string = initialData.week;
    const currentWeekDates = Array.from({ length: 7 }, (_, i) => shiftIso(currentWeek, i));
    const otherDayInWeek = currentWeekDates.find((d) => d !== today)!;
    const thirdDayInWeek = currentWeekDates.find((d) => d !== today && d !== otherDayInWeek)!;
    const pastWeekMonday = shiftIso(currentWeek, -14);
    const pastWorkoutDate = shiftIso(pastWeekMonday, 1); // Tuesday 2 weeks ago (10+ days ago)
    const raceDate = shiftIso(today, 42);

    // Seed an earlier-week workout via API so we can test historical heatmap jump, stale muscle recency, and Cmd+K deep-link across weeks
    const seedRes = await page.request.post(`/api/fitness/day/${pastWorkoutDate}/workouts`, {
      headers: { 'X-Timezone': tz },
      data: {
        id: `${pastWorkoutDate}-strength-seed`,
        sport: 'strength',
        title: 'Kettlebell Posterior Chain',
        intensity: 'strength',
        intensity_basis: 'not_applicable',
        duration_min: 40,
        exercises: [
          {
            name: 'Single-leg RDL',
            sets: 3,
            reps: 10,
            weight_lb: 35,
            muscle_groups: ['Hamstrings', 'Glutes'],
          },
        ],
      },
    });
    expect(seedRes.ok()).toBeTruthy();

    // Navigate to Life -> Fitness view
    await openStudioView(page, 'Life', 'Fitness');
    await expect(page.locator('.fit-day')).toHaveCount(7);

    // 0. Stacked weekly tally renders to the right of the Training Archive title (vertically stacked, non-overlapping)
    const weeklyTally = page.getByTestId('weekly-tally');
    await expect(weeklyTally).toBeVisible();
    await expect(weeklyTally).toContainText('Strength: 0');
    await expect(weeklyTally).toContainText('Cardio: 0');
    await expect(weeklyTally).toContainText('Rest: 0');

    const tallyLayout = await page.evaluate(() => {
      const title = document.querySelector('.fit-week-title')?.getBoundingClientRect();
      const tally = document.querySelector('[data-testid="weekly-tally"]')?.getBoundingClientRect();
      const controls = document.querySelector('.fit-week-controls')?.getBoundingClientRect();
      const rows = Array.from(document.querySelectorAll('.fit-week-tally-row')).map((el) =>
        el.getBoundingClientRect(),
      );
      return { title, tally, controls, rows };
    });
    expect(tallyLayout.title).toBeTruthy();
    expect(tallyLayout.tally).toBeTruthy();
    expect(tallyLayout.controls).toBeTruthy();
    expect(tallyLayout.rows).toHaveLength(3);
    expect(tallyLayout.tally!.left).toBeGreaterThanOrEqual(tallyLayout.title!.right - 2);
    expect(tallyLayout.tally!.right).toBeLessThanOrEqual(tallyLayout.controls!.left + 2);
    expect(tallyLayout.rows[0].bottom).toBeLessThanOrEqual(tallyLayout.rows[1].top + 1);
    expect(tallyLayout.rows[1].bottom).toBeLessThanOrEqual(tallyLayout.rows[2].top + 1);

    // Training Archive header '+ Add workout' opens existing Quick Log drawer pre-filled with today
    const weekSection = page.getByRole('region', { name: 'Weekly training calendar' });
    await weekSection.getByRole('button', { name: '+ Add workout' }).click();
    const logDialog = page.getByRole('dialog', { name: 'Log workout' });
    await expect(logDialog).toBeVisible();
    await expect(logDialog.getByLabel('Date')).toHaveValue(today);
    await page.keyboard.press('Escape');
    await expect(logDialog).toBeHidden();

    // 1. Log a Run workout for today via + Log Workout drawer
    await page.getByRole('button', { name: '+ Log Workout' }).click();
    await expect(logDialog).toBeVisible();
    await logDialog.getByLabel('Date').fill(today);
    await logDialog.getByLabel('Workout title').fill('Morning Aerobic Run');
    await logDialog.getByLabel('Duration (min)').fill('52');
    await logDialog.getByLabel('Distance (mi)').fill('6.4');
    await logDialog.getByLabel('Average HR (bpm)').fill('142');
    await logDialog.getByLabel('Maximum HR (bpm)').fill('156');
    await logDialog.getByLabel('Reported Z1–2 (min)').fill('44');
    await logDialog.getByLabel('Reported Z3–5 (min)').fill('8');
    await logDialog.getByRole('button', { name: 'Save workout' }).click();
    await expect(logDialog).toBeHidden();

    // Verify workout renders on calendar and weekly totals + stacked tally update
    const runCard = page.getByRole('button', { name: /Morning Aerobic Run/ });
    await expect(runCard).toBeVisible();
    await expect(page.locator('.fitness-page')).not.toContainText('(legacy / est.)');
    await expect(page.locator('.fit-metrics')).toContainText('6.4 mi');
    await expect(weeklyTally).toContainText('Strength: 0');
    await expect(weeklyTally).toContainText('Cardio: 1');
    await expect(weeklyTally).toContainText('Rest: 0');

    // 2. Click workout -> non-jumping right-side slide-over drawer opens, Esc closes without scroll jump
    await page.evaluate(() => window.scrollTo(0, 120));
    const scrollBefore = await page.evaluate(() => window.scrollY);
    await runCard.click();
    const detailDialog = page.getByRole('dialog', { name: 'Workout details' });
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog).toContainText('142 bpm');
    await expect(detailDialog).toContainText('44 min');
    await page.keyboard.press('Escape');
    await expect(detailDialog).toBeHidden();
    const scrollAfter = await page.evaluate(() => window.scrollY);
    expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(2);

    // 3. Edit workout from detail drawer and verify update persists
    await runCard.click();
    await detailDialog.getByRole('button', { name: 'Edit workout' }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit workout' });
    await expect(editDialog).toBeVisible();
    await editDialog.getByLabel('Workout title').fill('Morning Easy Tempo Run');
    await editDialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(editDialog).toBeHidden();
    await expect(page.getByRole('button', { name: /Morning Easy Tempo Run/ })).toBeVisible();

    // 4. Mark a Confirmed Rest Day using the day column '+' quick-add trigger
    await page.getByRole('button', { name: `Quick log for ${otherDayInWeek}` }).click();
    const restDialog = page.getByRole('dialog', { name: 'Log workout' });
    await restDialog.getByRole('button', { name: 'Confirmed Rest Day' }).click();
    await restDialog.getByRole('button', { name: 'Mark Rest Day' }).click();
    await expect(restDialog).toBeHidden();
    await expect(page.locator('.fit-rest')).toContainText('Rest day');
    // Explicit confirmed rest day increments Rest tally from 0 to 1
    await expect(weeklyTally).toContainText('Strength: 0');
    await expect(weeklyTally).toContainText('Cardio: 1');
    await expect(weeklyTally).toContainText('Rest: 1');

    // Clicking the Confirmed Rest Day cell in Training Archive opens Quick Log pre-filled with that exact date
    await page.locator(`[data-empty-day-date="${otherDayInWeek}"]`).click();
    await expect(logDialog).toBeVisible();
    await expect(logDialog.getByLabel('Date')).toHaveValue(otherDayInWeek);
    await page.keyboard.press('Escape');
    await expect(logDialog).toBeHidden();

    // 4b. Clicking an empty/unlogged day in Training Archive opens Quick Log pre-filled with that exact date
    await page.locator(`[data-empty-day-date="${thirdDayInWeek}"]`).click();
    await expect(logDialog).toBeVisible();
    await expect(logDialog.getByLabel('Date')).toHaveValue(thirdDayInWeek);
    await logDialog.getByRole('button', { name: 'Bike', exact: true }).click();
    await logDialog.getByLabel('Workout title').fill('Recovery Spin');
    await logDialog.getByLabel('Duration (min)').fill('30');
    await logDialog.getByRole('button', { name: 'Save workout' }).click();
    await expect(logDialog).toBeHidden();
    await expect(page.getByRole('button', { name: /Recovery Spin/ })).toBeVisible();
    await expect(weeklyTally).toContainText('Strength: 0');
    await expect(weeklyTally).toContainText('Cardio: 2');
    await expect(weeklyTally).toContainText('Rest: 1');

    // 4c. Clicking direct Edit button on a logged workout card opens existing Edit Workout drawer directly
    const spinSession = page.locator('.fit-session', { hasText: 'Recovery Spin' });
    await spinSession.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(editDialog).toBeVisible();
    await expect(editDialog.getByLabel('Workout title')).toHaveValue('Recovery Spin');
    await editDialog.getByLabel('Workout title').fill('Zone 2 Recovery Spin');
    await editDialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(editDialog).toBeHidden();
    await expect(page.getByRole('button', { name: /Zone 2 Recovery Spin/ })).toBeVisible();

    // Delete the recovery spin and verify stacked tally returns to Cardio: 1, Rest: 1 immediately
    await page.getByRole('button', { name: /Zone 2 Recovery Spin/ }).click();
    await detailDialog.getByRole('button', { name: /Delete workout/i }).click();
    await detailDialog.getByRole('button', { name: 'Confirm delete' }).click();
    await expect(detailDialog).toBeHidden();
    await expect(page.getByRole('button', { name: /Zone 2 Recovery Spin/ })).toHaveCount(0);
    await expect(weeklyTally).toContainText('Strength: 0');
    await expect(weeklyTally).toContainText('Cardio: 1');
    await expect(weeklyTally).toContainText('Rest: 1');

    // Clicking '+' on a logged day opens Quick Log pre-filled with that day's date for logging a second workout
    await page.getByRole('button', { name: `Quick log for ${today}` }).click();
    await expect(logDialog).toBeVisible();
    await expect(logDialog.getByLabel('Date')).toHaveValue(today);
    await page.keyboard.press('Escape');
    await expect(logDialog).toBeHidden();

    // 5. Log a Strength workout via Quick Log (auto-locks intensity to Strength / PT) with Exercise Builder
    await page.getByRole('button', { name: '+ Log Workout' }).click();
    await logDialog.getByLabel('Date').fill(today);
    await logDialog.getByRole('button', { name: 'Strength', exact: true }).click();
    await expect(logDialog.getByLabel('Intensity (locked to Strength / PT)')).toHaveValue(
      'Strength / PT',
    );
    await logDialog.getByLabel('Workout title').fill('Midweek Strength Session');
    await logDialog.getByLabel('Exercise 1 name').fill('Single-leg RDL');
    await logDialog.getByLabel('Exercise 1 sets').fill('4');
    await logDialog.getByLabel('Exercise 1 reps').fill('8');
    await logDialog.getByLabel('Exercise 1 weight').fill('45');
    await logDialog.getByLabel('Exercise 1 muscle groups').fill('Hamstrings, Glutes');
    await logDialog.getByRole('button', { name: 'Save workout' }).click();
    await expect(logDialog).toBeHidden();
    await expect(page.getByRole('button', { name: /Midweek Strength Session/ })).toBeVisible();
    await expect(weeklyTally).toContainText('Strength: 1');
    await expect(weeklyTally).toContainText('Cardio: 1');
    await expect(weeklyTally).toContainText('Rest: 1');

    // Click exercise inside Workout Detail Drawer -> opens inline Exercise Progression History
    await page.getByRole('button', { name: /Midweek Strength Session/ }).click();
    await expect(detailDialog).toBeVisible();
    await detailDialog.getByRole('button', { name: /Single-leg RDL/ }).click();
    await expect(detailDialog).toContainText('2 sessions logged');
    await expect(detailDialog).toContainText('+10 lb trend');
    await detailDialog.getByRole('button', { name: /Back to Midweek Strength Session/ }).click();
    await expect(detailDialog.getByRole('button', { name: 'Edit workout' })).toBeVisible();
    await page.keyboard.press('Escape');

    // 6. Paste JSON / ChatGPT Prompt tab: load prompt, Validate & Preview, Save to Journal
    await page.getByRole('button', { name: '+ Log Workout' }).click();
    await logDialog.getByRole('tab', { name: /Paste JSON/i }).click();
    await logDialog.getByRole('button', { name: 'Copy ChatGPT Logging Prompt' }).click();
    await expect(logDialog.getByRole('status')).toBeVisible();

    const jsonPayload = JSON.stringify({
      schema_version: 1,
      date: today,
      status: 'workouts',
      source: 'chat',
      confidence: 'confirmed',
      source_ref: 'Marathon Training Plan · E2E test',
      workouts: [
        {
          id: `${today}-walk-imported`,
          sport: 'walk',
          title: 'Incline Treadmill Walk',
          intensity: 'z1-2',
          intensity_basis: 'described',
          duration_min: 30,
          incline_percent: 8,
        },
      ],
    });
    await logDialog.getByLabel('Paste DayRecord JSON').fill(jsonPayload);
    await logDialog.getByRole('button', { name: 'Validate & Preview' }).click();
    await expect(logDialog.getByLabel('Import validation preview')).toContainText('+1 added');
    await expect(logDialog.getByLabel('Import validation preview')).toContainText('2 preserved');
    await logDialog.getByRole('button', { name: 'Save to Journal' }).click();
    await expect(logDialog).toBeHidden();
    await expect(page.getByRole('button', { name: /Incline Treadmill Walk/ })).toBeVisible();
    await expect(weeklyTally).toContainText('Strength: 1');
    await expect(weeklyTally).toContainText('Cardio: 2');
    await expect(weeklyTally).toContainText('Rest: 1');

    // Delete the imported walk from the detail drawer (2-step confirm) and verify removal
    await page.getByRole('button', { name: /Incline Treadmill Walk/ }).click();
    await detailDialog.getByRole('button', { name: /Delete workout/i }).click();
    await detailDialog.getByRole('button', { name: 'Confirm delete' }).click();
    await expect(detailDialog).toBeHidden();
    await expect(page.getByRole('button', { name: /Incline Treadmill Walk/ })).toHaveCount(0);
    await expect(weeklyTally).toContainText('Strength: 1');
    await expect(weeklyTally).toContainText('Cardio: 1');
    await expect(weeklyTally).toContainText('Rest: 1');

    // 7. Set Race Countdown & Weekly Targets via Targets drawer
    await page.getByRole('button', { name: 'Edit targets' }).click();
    const targetsDialog = page.getByRole('dialog', { name: 'Edit training targets and races' });
    await expect(targetsDialog).toBeVisible();
    await targetsDialog.getByLabel('Run miles / wk').fill('25');
    await targetsDialog.getByLabel('Strength / wk').fill('2');
    await targetsDialog.getByLabel('Active days / wk').fill('5');
    await targetsDialog.getByLabel('Race title').fill('Fall Marathon');
    await targetsDialog.getByLabel('Race date').fill(raceDate);
    await targetsDialog.getByLabel('Distance (mi, optional)').fill('26.2');
    await targetsDialog.getByRole('button', { name: '+ Add race' }).click();
    await targetsDialog.getByRole('button', { name: 'Save targets' }).click();
    await expect(targetsDialog).toBeHidden();

    const goalsStrip = page.getByRole('region', { name: 'Race countdown and weekly targets' });
    await expect(goalsStrip).toContainText('Fall Marathon');
    await expect(goalsStrip).toContainText('42 days');
    await expect(goalsStrip).toContainText('6.4 / 25 mi');
    await expect(goalsStrip).toContainText('1 / 2');

    // 8. Trends toggle: Mileage | Time | Zones | Sessions
    const trendGroup = page.getByRole('group', { name: 'Trend metric' });
    await trendGroup.getByRole('button', { name: 'Time' }).click();
    await expect(page.getByLabel('Weekly training time in minutes')).toContainText('52m');
    await trendGroup.getByRole('button', { name: 'Zones' }).click();
    await expect(page.getByLabel('Weekly heart-rate zone minutes')).toContainText('52m');
    await expect(page.locator('.fit-bar-seg-z12')).toHaveCount(1);
    await expect(page.locator('.fit-bar-seg-z35')).toHaveCount(1);
    await trendGroup.getByRole('button', { name: 'Sessions' }).click();
    await expect(page.getByLabel('Weekly session counts')).toContainText('2');
    await trendGroup.getByRole('button', { name: 'Mileage' }).click();

    // 9. Clickable Muscle Group in Strength Coverage opens Exercise Progression History drawer
    const coverage = page.getByRole('region', { name: 'Strength coverage and recency' });
    await coverage.getByRole('button', { name: /Hamstrings/ }).first().click();
    const exerciseHistoryDialog = page.getByRole('dialog', {
      name: 'Exercise progression history',
    });
    await expect(exerciseHistoryDialog).toBeVisible();
    await expect(exerciseHistoryDialog).toContainText('Single-leg RDL');
    await page.keyboard.press('Escape');
    await expect(exerciseHistoryDialog).toBeHidden();

    // 10. 12-week Consistency Heatmap renders 84 tiles with 12 aligned non-overlapping week range headers and clicking a past week tile navigates there
    const heatmap = page.getByRole('region', { name: '12-week consistency heatmap' });
    await expect(heatmap.locator('.fit-heat-tile')).toHaveCount(84);
    const weekHeaders = heatmap.locator('.fit-heatmap-week-label');
    await expect(weekHeaders).toHaveCount(12);
    const headerLayout = await heatmap.locator('.fit-heatmap-week-col').evaluateAll((cols) =>
      cols.map((col) => {
        const label = col.querySelector('.fit-heatmap-week-label') as HTMLElement | null;
        const firstTile = col.querySelector('.fit-heat-tile') as HTMLElement | null;
        const lr = label!.getBoundingClientRect();
        const tr = firstTile!.getBoundingClientRect();
        return {
          text: (label!.textContent || '').trim(),
          ariaLabel: label!.getAttribute('aria-label') || '',
          title: label!.getAttribute('title') || '',
          left: lr.left,
          right: lr.right,
          bottom: lr.bottom,
          tileLeft: tr.left,
          tileRight: tr.right,
          tileTop: tr.top,
          scrollWidth: label!.scrollWidth,
          clientWidth: label!.clientWidth,
        };
      }),
    );
    expect(headerLayout).toHaveLength(12);
    for (let i = 0; i < headerLayout.length; i++) {
      const h = headerLayout[i];
      expect(h.text).toMatch(/^[A-Z][a-z]{2} \d{1,2}–(?:[A-Z][a-z]{2} )?\d{1,2}$/);
      expect(h.ariaLabel).toMatch(/^Week of [A-Z][a-z]{2} \d{1,2}.*–.*[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
      expect(h.title).toBe(h.ariaLabel);
      expect(h.bottom).toBeLessThanOrEqual(h.tileTop + 1);
      expect(Math.abs(h.left - h.tileLeft)).toBeLessThanOrEqual(2);
      expect(Math.abs(h.right - h.tileRight)).toBeLessThanOrEqual(2);
      expect(h.scrollWidth).toBeLessThanOrEqual(h.clientWidth + 1);
      if (i > 0) {
        expect(h.left).toBeGreaterThanOrEqual(headerLayout[i - 1].right - 0.5);
      }
    }
    // Click the tile for the seeded past workout date (2 weeks ago)
    const pastTile = heatmap.locator(
      `button.fit-heat-tile[aria-label*="1 session"][aria-label*="40 min"]`,
    );
    await expect(pastTile).toBeVisible();
    await pastTile.click();
    await expect(page.getByRole('button', { name: /Kettlebell Posterior Chain/ })).toBeVisible();
    await expect(weeklyTally).toContainText('Strength: 1');
    await expect(weeklyTally).toContainText('Cardio: 0');
    await expect(weeklyTally).toContainText('Rest: 0');

    // On a past archive week, '+ Add workout' pre-fills that viewed week's start date
    await weekSection.getByRole('button', { name: '+ Add workout' }).click();
    await expect(logDialog).toBeVisible();
    await expect(logDialog.getByLabel('Date')).toHaveValue(pastWeekMonday);
    await page.keyboard.press('Escape');
    await expect(logDialog).toBeHidden();

    // 11. Today live Fitness card shows weekly miles, race countdown, and auto-checkoff!
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    const fitnessCard = page.locator('.today-item[data-domain="fitness"]');
    await expect(fitnessCard).toBeVisible();
    await expect(fitnessCard).toContainText('Complete');
    await expect(fitnessCard).toContainText('6.4/25 mi');
    await expect(fitnessCard).toContainText('Fall Marathon');
    await expect(fitnessCard).toContainText('42d');

    // 12. Cmd+K Global Search finds the earlier-week workout by exercise/title and deep-links straight to that week + opens its Detail Drawer!
    await page.getByRole('button', { name: 'Search (⌘K)' }).click();
    const palette = page.getByRole('dialog', { name: 'Global search' });
    await expect(palette).toBeVisible();
    await palette.locator('input[type="search"]').fill('Kettlebell Posterior');
    const fitnessHit = palette.locator('[data-result-kind="fitness_workout"]').first();
    await expect(fitnessHit).toBeVisible();
    await expect(fitnessHit).toContainText('Kettlebell Posterior Chain');
    await fitnessHit.click();

    await expect(palette).toBeHidden();
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog).toContainText('Kettlebell Posterior Chain');
    await expect(detailDialog).toContainText('Single-leg RDL');
  });
});

test('exact zone durations persist and show in weekly trends', async ({ page }) => {
  await page.goto('/');
  await openStudioView(page, 'Life', 'Fitness');
  await page.getByRole('button', { name: '+ Log Workout' }).click();
  const dialog = page.getByRole('dialog', { name: 'Log workout' });
  await dialog.getByLabel('Workout title').fill('Synthetic zone cycle');
  await dialog.getByLabel('Duration (min)').fill('50');
  await dialog.getByRole('textbox', { name: 'Goal', exact: true }).fill('Easy aerobic');
  await dialog.getByRole('textbox', { name: 'RPE', exact: true }).fill('6/10');
  await dialog.getByLabel('Session Feedback').fill('Smooth synthetic effort');
  await dialog.getByLabel('Zone 1 duration').fill('12:33');
  await dialog.getByLabel('Zone 2 duration').fill('28:50');
  await dialog.getByLabel('Zone 3 duration').fill('2');
  await dialog.getByRole('button', { name: 'Save workout' }).click();
  await expect(dialog).toBeHidden();
  const card = page.locator('.fit-session', { hasText: 'Synthetic zone cycle' });
  await expect(card).toContainText('Z1 12:33');
  await expect(card).not.toContainText('Smooth synthetic effort');
  await card.locator('.fit-session-main').click();
  const detail = page.getByRole('dialog', { name: 'Workout details' });
  await expect(detail).toContainText('Smooth synthetic effort');
  const notes = detail.getByLabel('Workout notes');
  await expect(notes.locator('.fit-workout-note-row')).toHaveCount(5);
  await expect(notes).toContainText('Easy aerobic');
  await expect(notes).toContainText('6/10');
  await expect(notes.getByText('No entry')).toHaveCount(2);
  expect(await detail.locator('.fit-workout-notes').evaluate(el => Boolean(el.compareDocumentPosition(el.parentElement!.querySelector('.fit-provenance-box')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await detail.getByRole('button', { name: 'Close workout details' }).click();
  await expect(page.getByLabel('Weekly measured HR zones')).toContainText('Z228:50');
  await card.getByRole('button', { name: 'Edit', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit workout' });
  await expect(edit.getByLabel('Zone 3 duration')).toHaveValue('2:00');
  await expect(edit.getByLabel('Session Feedback')).toHaveValue('Smooth synthetic effort');
  await expect(edit.getByRole('textbox', { name: 'Goal', exact: true })).toHaveValue('Easy aerobic');
  await expect(edit.getByRole('textbox', { name: 'RPE', exact: true })).toHaveValue('6/10');
  await edit.getByLabel('Session Feedback').fill('Updated synthetic effort');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await page.reload();
  await expect(page.getByLabel('Weekly measured HR zones')).toContainText('Z32:00');
  await page.getByRole('button', { name: 'Zones', exact: true }).click();
  await expect(page.locator('.fit-zones-detail')).toContainText('Z1 12:33');
});

test('buttons stay opaque and the dark heatmap has distinct colors', async ({ page }) => {
  await page.goto('/');
  await openStudioView(page, 'Life', 'Fitness');
  for (const dark of [false, true]) {
    if (dark) await page.getByRole('button', { name: 'Dark mode' }).click();
    const button = page.getByRole('button', { name: '+ Log Workout' });
    await button.hover();
    await expect(button).toHaveCSS("opacity", "1");
    await page.waitForTimeout(250);
    const before = await button.evaluate(el => ({ opacity: getComputedStyle(el).opacity, color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
    const box = (await button.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const active = await button.evaluate(el => ({ opacity: getComputedStyle(el).opacity, color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
    expect(active).toEqual(before);
    await page.mouse.up();
    await expect(page.getByRole('dialog', { name: 'Log workout' })).toBeVisible();
    await page.keyboard.press('Escape');
    await button.focus();
    await expect(button).toHaveCSS('opacity', '1');
    await expect.poll(() => button.evaluate(el => ({ opacity: getComputedStyle(el).opacity, color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }))).toEqual(before);
    if (dark) {
      const colors = await page.locator('.fit-heat-swatch').evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor));
      expect(new Set(colors).size).toBeGreaterThanOrEqual(6);
      await expect(page.locator('.fit-heatmap-week-label').first()).toHaveCSS('color', 'rgb(199, 209, 208)');
    }
  }
});

test('Fitness shortcut setup displays and copies endpoint and prompt in both themes', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/api/mobile/setup-info', route => route.fulfill({ json: {
    tailscale_detected: true, tailscale_hostname: 'alex.tail123.ts.net', local_origin_hint: 'http://localhost:3000',
  }}));
  await page.goto('/');
  await openStudioView(page, 'Life', 'Fitness');
  await page.getByRole('button', { name: 'iPhone Shortcut & ChatGPT Setup' }).click();
  const panel = page.getByRole('region', { name: 'iPhone Shortcut and ChatGPT Setup' });
  await expect(panel).toContainText('https://alex.tail123.ts.net/api/fitness/quick-capture');
  await panel.getByRole('button', { name: 'Copy Endpoint URL' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('https://alex.tail123.ts.net/api/fitness/quick-capture');
  await panel.getByRole('button', { name: 'Copy ChatGPT Prompt' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('zone_seconds');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(panel).toBeVisible();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(panel).toBeVisible();
});


test('weekly balance shows five zones above session categories without overflow', async ({ page }) => {
  await page.goto('/');
  await openStudioView(page, 'Life', 'Fitness');
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    for (const dark of [false, true]) {
      const toggle = page.getByRole('button', { name: 'Dark mode' });
      if ((await toggle.getAttribute('aria-pressed') === 'true') !== dark) await toggle.click();
      await expect(toggle).toHaveAttribute('aria-pressed', String(dark));
      const balance = page.locator('.fit-balance');
      const zones = balance.getByLabel('Weekly measured HR zones');
      await expect(zones.locator('.fit-balance-zone')).toHaveCount(5);
      const tally = balance.getByLabel('Weekly session tally');
      await expect(tally).toContainText('Cardio');
      await expect(tally).toContainText(/Run \d+ · Bike \d+ · Walk \d+/);
      await expect(tally).not.toContainText('Other');
      await expect(tally).toContainText('Strength');
      await expect(tally).toContainText(/Upper \d+ · Lower \d+ · Both \d+/);
      await expect(tally).toContainText('Rest');
      for (let i = 1; i <= 5; i++) await expect(zones.locator('.fit-balance-zone').nth(i - 1)).toContainText(`Z${i}`);
      await expect(page.locator('.fitness-page')).not.toContainText('(legacy / est.)');
      const layout = await balance.evaluate(el => {
        const zone = el.querySelector('.fit-balance-zones')!.getBoundingClientRect();
        const categories = el.querySelector('.fit-balance-tally')!.getBoundingClientRect();
        const items = Array.from(el.querySelectorAll('.fit-balance-zone')).map(item => item.getBoundingClientRect());
        return { zone, categories, items, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
      });
      expect(layout.zone.bottom).toBeLessThanOrEqual(layout.categories.top);
      expect(layout.items.every(item => Math.abs(item.top - layout.items[0].top) <= 1 && item.left >= layout.zone.left - 1 && item.right <= layout.zone.right + 1)).toBeTruthy();
      expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
    }
  }
});


test('cardio/strength classification updates weekly balance, detail badges, and dark-mode training trends', async ({ page }) => {
  await page.goto('/');
  const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York');
  const initialRes = await page.request.get('/api/fitness/week', { headers: { 'X-Timezone': tz } });
  expect(initialRes.ok()).toBeTruthy();
  const initialData = await initialRes.json();
  // Use the previous week (clean slate inside the 8-week trends window) so counts are deterministic.
  const targetWeek = shiftIso(initialData.week, -7);
  const day1 = targetWeek;
  const day2 = shiftIso(targetWeek, 1);

  await openStudioView(page, 'Life', 'Fitness');

  const logDialog = page.getByRole('dialog', { name: 'Log workout' });
  const editDialog = page.getByRole('dialog', { name: 'Edit workout' });
  const detailDialog = page.getByRole('dialog', { name: 'Workout details' });

  // 1. Log a Cardio · Bike workout with measured zones
  await page.getByRole('button', { name: '+ Log Workout' }).click();
  await expect(logDialog).toBeVisible();
  await logDialog.getByLabel('Date').fill(day1);
  await logDialog.getByRole('group', { name: 'Category' }).getByRole('button', { name: 'Cardio', exact: true }).click();
  await logDialog.getByRole('group', { name: 'Sport' }).getByRole('button', { name: 'Bike', exact: true }).click();
  await logDialog.getByLabel('Workout title').fill('Zone 2 Spin');
  await logDialog.getByLabel('Duration (min)').fill('45');
  await logDialog.getByLabel('Zone 1 duration').fill('5:00');
  await logDialog.getByLabel('Zone 2 duration').fill('32:00');
  await logDialog.getByLabel('Zone 3 duration').fill('8:00');
  await logDialog.getByRole('button', { name: 'Save workout' }).click();
  await expect(logDialog).toBeHidden();

  // 2. Log a Cardio · Other (Rowing) workout -> triggers "· Other 1" in Cardio breakdown
  await page.getByRole('button', { name: '+ Log Workout' }).click();
  await logDialog.getByLabel('Date').fill(day1);
  await logDialog.getByRole('group', { name: 'Category' }).getByRole('button', { name: 'Cardio', exact: true }).click();
  await logDialog.getByRole('group', { name: 'Sport' }).getByRole('button', { name: 'Other', exact: true }).click();
  await logDialog.getByLabel('Workout title').fill('Erg Rowing');
  await logDialog.getByLabel('Duration (min)').fill('25');
  await logDialog.getByRole('button', { name: 'Save workout' }).click();
  await expect(logDialog).toBeHidden();

  // 3. Log a Strength · Upper workout, then edit to Strength · Both
  await page.getByRole('button', { name: '+ Log Workout' }).click();
  await logDialog.getByLabel('Date').fill(day2);
  await logDialog.getByRole('group', { name: 'Category' }).getByRole('button', { name: 'Strength', exact: true }).click();
  await logDialog.getByRole('group', { name: 'Strength focus' }).getByRole('button', { name: 'Upper', exact: true }).click();
  await logDialog.getByLabel('Workout title').fill('Push & Pull');
  await logDialog.getByRole('button', { name: 'Save workout' }).click();
  await expect(logDialog).toBeHidden();

  const cardioCard = page.getByTestId('balance-cardio');
  const strengthCard = page.getByTestId('balance-strength');
  await expect(cardioCard).toContainText('2');
  await expect(cardioCard).toContainText('Run 0 · Bike 1 · Walk 0 · Other 1');
  await expect(strengthCard).toContainText('1');
  await expect(strengthCard).toContainText('Upper 1 · Lower 0 · Both 0');
  await expect(page.getByTestId('weekly-tally')).toContainText('Cardio: 2');
  await expect(page.getByTestId('weekly-tally')).toContainText('Strength: 1');

  // Verify detail modal displays subtle classification badge without cluttering main card
  await page.locator('.fit-session', { hasText: 'Zone 2 Spin' }).locator('.fit-session-main').click();
  await expect(detailDialog.getByTestId('workout-classification-badge')).toHaveText('Cardio · Bike');
  await page.keyboard.press('Escape');

  await page.locator('.fit-session', { hasText: 'Push & Pull' }).locator('.fit-session-main').click();
  await expect(detailDialog.getByTestId('workout-classification-badge')).toHaveText('Strength · Upper');
  await detailDialog.getByRole('button', { name: 'Edit workout' }).click();
  await expect(editDialog).toBeVisible();
  await editDialog.getByRole('group', { name: 'Strength focus' }).getByRole('button', { name: 'Both', exact: true }).click();
  await editDialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(editDialog).toBeHidden();

  await expect(strengthCard).toContainText('Upper 0 · Lower 0 · Both 1');
  await page.locator('.fit-session', { hasText: 'Push & Pull' }).locator('.fit-session-main').click();
  await expect(detailDialog.getByTestId('workout-classification-badge')).toHaveText('Strength · Both');
  await page.keyboard.press('Escape');

  // 4. Verify Training Trends in dark mode: crisp contrast, distinct colors across Time / Zones / Sessions
  const toggle = page.getByRole('button', { name: 'Dark mode' });
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  const trends = page.getByRole('region', { name: 'Training trends' });
  const trendGroup = trends.getByRole('group', { name: 'Trend metric' });

  const contrastRatio = (a: string, b: string) => {
    const parse = (rgb: string) => {
      const m = rgb.match(/\d+/g)!.map(Number);
      const lin = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * lin(m[0]) + 0.7152 * lin(m[1]) + 0.0722 * lin(m[2]);
    };
    const l1 = parse(a);
    const l2 = parse(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  // Time mode single-series bar fill must be clearly visible against dark panel
  await trendGroup.getByRole('button', { name: 'Time' }).click();
  const timePalette = await trends.evaluate((el) => {
    const panelBg = getComputedStyle(el).backgroundColor;
    const bar = el.querySelector('.fit-bar-current .fit-bar-fill') as HTMLElement;
    const label = el.querySelector('.fit-bar-current .fit-bar-label') as HTMLElement;
    const dateEl = el.querySelector('.fit-bar-current .fit-bar-date') as HTMLElement;
    return {
      panelBg,
      barBg: getComputedStyle(bar).backgroundColor,
      labelColor: getComputedStyle(label).color,
      dateColor: getComputedStyle(dateEl).color,
    };
  });
  expect(contrastRatio(timePalette.barBg, timePalette.panelBg)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(timePalette.labelColor, timePalette.panelBg)).toBeGreaterThanOrEqual(7);
  expect(contrastRatio(timePalette.dateColor, timePalette.panelBg)).toBeGreaterThanOrEqual(4.5);

  // Zones mode: all 5 zone colors distinct & high contrast, readable legend & detail bar
  await trendGroup.getByRole('button', { name: 'Zones' }).click();
  const zonesPalette = await trends.evaluate((el) => {
    const panelBg = getComputedStyle(el).backgroundColor;
    const legend = el.querySelector('.fit-zones-legend') as HTMLElement;
    const dots = [1, 2, 3, 4, 5].map((n) =>
      getComputedStyle(el.querySelector(`.fit-zones-legend .fit-bar-zone-${n}`) as HTMLElement).backgroundColor,
    );
    const detail = el.querySelector('.fit-zones-detail') as HTMLElement;
    return {
      panelBg,
      legendColor: getComputedStyle(legend).color,
      dots,
      detailBg: getComputedStyle(detail).backgroundColor,
      detailColor: getComputedStyle(detail).color,
    };
  });
  expect(new Set(zonesPalette.dots).size).toBe(5);
  for (const dotColor of zonesPalette.dots) {
    expect(contrastRatio(dotColor, zonesPalette.panelBg)).toBeGreaterThanOrEqual(4.0);
  }
  expect(contrastRatio(zonesPalette.legendColor, zonesPalette.panelBg)).toBeGreaterThanOrEqual(7);
  expect(contrastRatio(zonesPalette.detailColor, zonesPalette.detailBg)).toBeGreaterThanOrEqual(7);

  // Sessions mode: stacked Cardio + Strength segments with distinct bright dark-mode colors & breakdown detail
  await trendGroup.getByRole('button', { name: 'Sessions' }).click();
  const targetBar = trends.locator(`.fit-bar-column[data-week-start="${targetWeek}"]`);
  await expect(targetBar.locator('.fit-bar-seg-cardio')).toHaveCount(1);
  await expect(targetBar.locator('.fit-bar-seg-strength')).toHaveCount(1);
  await expect(trends.locator('.fit-zones-detail')).toContainText('Cardio 2 (Run 0 · Bike 1 · Walk 0 · Other 1)');
  await expect(trends.locator('.fit-zones-detail')).toContainText('Strength 1 (Upper 0 · Lower 0 · Both 1)');
  const sessionsPalette = await trends.evaluate((el) => {
    const panelBg = getComputedStyle(el).backgroundColor;
    const cardioBg = getComputedStyle(el.querySelector('.fit-bar-current .fit-bar-seg-cardio') as HTMLElement).backgroundColor;
    const strengthBg = getComputedStyle(el.querySelector('.fit-bar-current .fit-bar-seg-strength') as HTMLElement).backgroundColor;
    return { panelBg, cardioBg, strengthBg };
  });
  expect(sessionsPalette.cardioBg).not.toBe(sessionsPalette.strengthBg);
  expect(contrastRatio(sessionsPalette.cardioBg, sessionsPalette.panelBg)).toBeGreaterThanOrEqual(4.5);
  expect(contrastRatio(sessionsPalette.strengthBg, sessionsPalette.panelBg)).toBeGreaterThanOrEqual(4.5);
});


test('legacy string workout notes appear as session feedback', async ({ page }) => {
  await page.goto('/');
  const week = await (await page.request.get('/api/fitness/week')).json();
  const result = await page.request.post(`/api/fitness/day/${week.today}/workouts`, { data: {
    id: 'synthetic-legacy-notes', sport: 'run', title: 'Legacy synthetic notes',
    intensity: 'unknown', intensity_basis: 'unknown', notes: 'Legacy feedback',
  } });
  expect(result.ok()).toBeTruthy();
  await openStudioView(page, 'Life', 'Fitness');
  await page.locator('.fit-session', { hasText: 'Legacy synthetic notes' }).locator('.fit-session-main').click();
  const notes = page.getByRole('dialog', { name: 'Workout details' }).getByLabel('Workout notes');
  await expect(notes).toContainText('Legacy feedback');
  await expect(notes.getByText('No entry')).toHaveCount(4);
});
