import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
test.beforeAll(() => {
  execFileSync(process.env.E2E_PYTHON || 'python', [resolve('tests/seed_investing_fixture.py'), process.env.PERSONAL_OS_E2E_DB_PATH!]);
});

test('Investing research, explicit approval and independent portfolio', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Strategy').click();
  await page.getByRole('tab', { name: 'Investing', exact: true }).click();
  for (const width of [1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const tops = await page
      .locator('.global-nav button')
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().top));
    expect(tops).toHaveLength(5);
    expect(new Set(tops).size).toBe(1);
    const subTops = await page
      .locator('.studio-subnav-tab')
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().top));
    expect(subTops).toHaveLength(2);
    expect(new Set(subTops).size).toBe(1);
  }
  await expect(button('Overview')).toBeVisible();
  await expect(
    page.getByText('Review fictional prototype alternatives', { exact: true }),
  ).toBeVisible();
  await button('Watchlist').click();
  await expect(page.getByText('36 instruments + direct Treasuries')).toBeVisible();
  const nvda = page.locator('.inv-grid button').filter({ hasText: 'NVDA' });
  await nvda.click();
  await expect(page.getByText('Missing evidence', { exact: true })).toBeVisible();
  await button('Close').click();
  await button('Research').click();
  await expect(page.locator('.inv-grid article')).toHaveCount(10);
  await expect(page.getByLabel('Regime history')).toBeVisible();
  await expect(page.locator('.ledger tbody').first().locator('tr')).toHaveCount(11);
  await expect(page.getByText(/Bond Comparison/)).toBeVisible();
  await button('+ Log Sector Snapshot').click();
  await page.locator('input[name=snapshot_date]').fill('2026-12-20');
  await page.locator('input[name=source]').fill('Synthetic sector evidence');
  await button('Log Sector Snapshot').click();
  await expect(page.locator('.ledger').first()).toContainText('Synthetic sector evidence');
  await button('UST-DIRECT').first().click();
  await expect(page.locator('dialog')).toContainText('Instrument Inspector');
  await button('Close').click();
  const theme = page.locator('.inv-grid article h3 button').first();
  await theme.click();
  await button('Edit Theme').click();
  await page.locator('textarea[name=hypothesis]').fill('Synthetic theme revision');
  await button('Save changes').click();
  await expect(page.getByText('Synthetic theme revision', { exact: false }).first()).toBeVisible();
  await button('Import Update').click();
  const event = {
    event_id: 'fixture-nvda',
    schema_version: '1.0',
    source_timestamp: '2026-12-21T10:00:00Z',
    provenance: 'Synthetic',
    summary: 'Review NVDA',
    mutations: {
      research_snapshots: [5, 6].map((n) => ({
        symbol: 'NVDA',
        snapshot_date: '2026-12-1' + n,
        valuation_score: n,
        technicals_score: n,
        fundamentals_score: n,
        macro_sector_score: n,
        component_inputs: { example: 'fixture' },
      })),
      instrument_upserts: [{ symbol: 'NVDA', thesis: 'Synthetic revised thesis' }],
      decision_entries: [
        {
          decision_date: '2026-12-21',
          decision_type: 'no_action',
          title: 'Synthetic review',
          summary: 'Wait for evidence',
          instruments: ['NVDA'],
        },
      ],
    },
  };
  await page.getByLabel('Paste JSON').fill(JSON.stringify(event));
  await button('Preview Update').click();
  await expect(page.getByRole('heading', { name: 'Preview & Diff' })).toBeVisible();
  await expect(page.locator('dialog')).toContainText('Synthetic revised thesis');
  await button('Approve & Apply').click();
  await expect(page.getByText('Update approved')).toBeVisible();
  await button('Preview Update').click();
  await expect(page.getByText('Already imported')).toBeVisible();
  await button('Close').click();
  await button('Decisions').click();
  await expect(page.getByText('Synthetic review', { exact: true })).toHaveCount(1);
  await button('Watchlist').click();
  await nvda.click();
  await expect(page.locator('dialog')).toContainText('Synthetic revised thesis');
  await button('Close').click();
  await button('Portfolio').click();
  await expect(page.getByText('No confirmed holdings yet.')).toBeVisible();
  await button('Import Holdings (CSV / JSON)').click();
  await page
    .getByLabel('Holdings CSV or JSON')
    .fill('symbol,market_value,cost_basis,expense_ratio\nZZ,100,70,0.1');
  await button('Preview Holdings').click();
  await button('Approve Holdings').click();
  await button('Edit Holding').click();
  await page.locator('input[name=market_value]').fill('120');
  await button('Save changes').click();
  await expect(page.getByText(/Market \$120/)).toBeVisible();
  for (const name of ['Allocation & Exposure', 'Concentration Posture', 'Advisory Fee Comparison'])
    await expect(page.getByRole('heading', { name })).toBeVisible();
  await button('Backup & Restore').click();
  await page.getByLabel('Passphrase', { exact: true }).fill('synthetic fixture');
  const file = page.waitForEvent('download');
  await button('Download encrypted backup').click();
  await page
    .getByLabel('Backup JSON', { exact: true })
    .fill(await readFile(await (await file).path(), 'utf8'));
  await button('Verify & Preview').click();
  await expect(button('Restore Backup')).toBeVisible();
  await button('Close').click();
  await button('Watchlist').click();
  await expect(page.getByText('36 instruments + direct Treasuries')).toBeVisible();
  await button('Search (⌘K)').click();
  const search = page.getByRole('dialog', { name: 'Global search' });
  await search.getByRole('searchbox').fill('NVDA');
  await search.locator('[data-result-kind="investing"]').filter({ hasText: 'NVIDIA' }).first().click();
  await expect(page.locator('.inv dialog')).toContainText('Synthetic revised thesis');
  await expect(page.getByLabel('Historical score sparkline').locator('circle')).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('manual allocation and decision links open existing research', async ({ page, request }) => {
  for (const holding of [
    { symbol: 'NVDA', account_label: 'Drilldown primary', market_value: 125 },
    { symbol: 'UST-DIRECT', account_label: 'Drilldown treasury', market_value: 50 },
  ]) {
    const result = await request.post('/api/investing/portfolio/holdings', { data: holding });
    expect(result.ok(), await result.text()).toBeTruthy();
  }
  const decision = await request.post('/api/investing/decisions', { data: {
    decision_date: '2026-12-22', decision_type: 'no_action', title: 'Synthetic drilldown decision',
    summary: 'Synthetic test', instruments: ['NVDA'], provenance: 'Synthetic test',
  } });
  expect(decision.ok(), await decision.text()).toBeTruthy();

  await page.goto('/');
  await page.getByRole('button', { name: 'Strategy', exact: true }).click();
  await page.getByRole('tab', { name: 'Investing', exact: true }).click();
  await page.getByRole('button', { name: 'Portfolio', exact: true }).click();
  await page.getByLabel('Group holdings by').selectOption('account');
  await page.getByRole('button', { name: 'Drilldown primary', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'NVDA · Drilldown primary' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'UST-DIRECT · Drilldown treasury' })).toHaveCount(0);
  await page.getByRole('button', { name: 'View NVDA research', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Drilldown primary · — shares · $125')).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Synthetic drilldown decision' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Robotics', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Theme Deep-Dive' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'Decisions', exact: true }).click();
  await page.getByLabel('Decision instrument').selectOption('NVDA');
  const journal = page.getByRole('heading', { name: 'Synthetic drilldown decision' }).locator('..');
  await journal.getByRole('button', { name: 'NVDA research' }).click();
  await expect(dialog.getByRole('heading', { name: 'NVDA · Instrument Inspector' })).toBeVisible();
  await dialog.getByRole('button', { name: 'View manual positions' }).click();
  await expect(page.getByRole('heading', { name: 'NVDA · Drilldown primary' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'UST-DIRECT · Drilldown treasury' })).toHaveCount(0);
});
