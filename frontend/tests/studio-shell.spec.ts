import { test, expect } from '@playwright/test';
import { openStudioView } from './navHelper';

test.describe('5-Domain Studio Shell navigation', () => {
  test('renders 5 calm desktop domains without wrapping, remembers last-visited view per domain, supports pinning & keyboard nav', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });

    await page.goto('/');

    const nav = page.getByRole('navigation', { name: 'Application navigation' });
    const domainButtons = nav.getByRole('button');
    await expect(domainButtons).toHaveCount(5);
    await expect(domainButtons).toHaveText(['Today', 'Learn', 'Library', 'Strategy', 'Life']);
    await expect(nav.getByRole('button', { name: 'Today', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // Today is a single-view domain: contextual sub-navigation strip is absent
    await expect(page.locator('.studio-subnav')).toHaveCount(0);

    // 1440px and 1280px single-row layout with zero horizontal overflow
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      const tops = await nav
        .locator('button')
        .evaluateAll((nodes) => nodes.map((n) => Math.round(n.getBoundingClientRect().top)));
      expect(tops).toHaveLength(5);
      expect(new Set(tops).size).toBe(1);
      await expect(
        page.evaluate(() => document.documentElement.scrollWidth),
      ).resolves.toBeLessThanOrEqual(width);
    }

    // Visit Library -> Resources, verify sub-nav role="tablist" & keyboard navigation
    await openStudioView(page, 'Library', 'Resources');
    await expect(nav.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const libSubnav = page.getByRole('navigation', { name: 'Library navigation' });
    const libTablist = libSubnav.getByRole('tablist', { name: 'Library views' });
    await expect(libTablist.getByRole('tab')).toHaveText(['Reading & Ideas', 'Resources', 'Synthesize']);
    await expect(libTablist.getByRole('tab', { name: 'Resources', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Keyboard ArrowLeft inside sub-nav tablist switches to Reading & Ideas, ArrowRight returns to Resources
    await libTablist.getByRole('tab', { name: 'Resources', exact: true }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(
      libTablist.getByRole('tab', { name: 'Reading & Ideas', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(libTablist.getByRole('tab', { name: 'Resources', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Visit Life -> Fitness, switch to Today, then click Life -> returns to Fitness (last-visited memory)
    await openStudioView(page, 'Life', 'Fitness');
    await expect(page.locator('.fit-day')).toHaveCount(7);
    const lifeSubnav = page.getByRole('navigation', { name: 'Life navigation' });
    await expect(lifeSubnav.getByRole('tab')).toHaveText([
      'People',
      'Life Admin',
      'Fitness',
      'Meditation',
    ]);

    // Pin Fitness to top bar and verify pinned shortcut works across domains & survives reload
    await lifeSubnav.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect(lifeSubnav.getByRole('button', { name: 'Pinned', exact: true })).toBeVisible();
    const pinnedBar = page.locator('.studio-pinned-bar');
    await expect(pinnedBar.getByRole('button', { name: 'Fitness', exact: true })).toBeVisible();

    await nav.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(page.locator('.studio-subnav')).toHaveCount(0);

    // Clicking Life returns directly to last-visited Fitness
    await nav.getByRole('button', { name: 'Life', exact: true }).click();
    await expect(
      lifeSubnav.getByRole('tab', { name: 'Fitness', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');

    // Clicking Library returns directly to last-visited Resources
    await nav.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(
      libTablist.getByRole('tab', { name: 'Resources', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');

    // Reload preserves current page, last-visited domain memory, and pinned shortcut
    await page.reload();
    await expect(nav.getByRole('button', { name: 'Library', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(
      page.getByRole('tab', { name: 'Resources', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');
    await expect(
      page.locator('.studio-pinned-bar').getByRole('button', { name: 'Fitness', exact: true }),
    ).toBeVisible();

    // Jump via pinned Fitness chip and then unpin it cleanly
    await page.locator('.studio-pinned-bar').getByRole('button', { name: 'Fitness', exact: true }).click();
    await expect(nav.getByRole('button', { name: 'Life', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.locator('.studio-pinned-bar').getByRole('button', { name: 'Unpin Fitness' }).click();
    await expect(page.locator('.studio-pinned-bar')).toHaveCount(0);

    // Cmd+K opens with 5 domain groups and seamlessly activates parent domain + sub-view
    await page.keyboard.press('Meta+k');
    const dialog = page.getByRole('dialog', { name: 'Global search' });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.command-palette-group-label')).toHaveText([
      'Today',
      'Learn',
      'Library',
      'Strategy',
      'Life',
    ]);
    await dialog.getByRole('option', { name: /Investing/ }).click();
    await expect(dialog).toBeHidden();
    await expect(nav.getByRole('button', { name: 'Strategy', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(
      page.getByRole('tab', { name: 'Investing', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');

    // Legacy localStorage personal-os:page backwards compatibility
    await page.evaluate(() => {
      localStorage.setItem('personal-os:page', JSON.stringify('Life Admin'));
    });
    await page.reload();
    await expect(nav.getByRole('button', { name: 'Life', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(
      page.getByRole('tab', { name: 'Life Admin', exact: true }),
    ).toHaveAttribute('aria-selected', 'true');

    expect(errors).toEqual([]);
  });

  test('mobile 390px shell docks 5 domains at bottom with scrollable sub-pills and zero horizontal overflow', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const nav = page.getByRole('navigation', { name: 'Application navigation' });
    await expect(nav.getByRole('button')).toHaveCount(5);

    // Bottom dock sits anchored at bottom of 844px viewport
    const navBox = await nav.boundingBox();
    expect(navBox).not.toBeNull();
    expect(navBox!.y + navBox!.height).toBeGreaterThanOrEqual(840);
    expect(navBox!.width).toBeLessThanOrEqual(390);

    for (const domain of ['Today', 'Learn', 'Library', 'Strategy', 'Life'] as const) {
      await nav.getByRole('button', { name: domain, exact: true }).click();
      await expect(
        page.evaluate(() => document.documentElement.scrollWidth),
      ).resolves.toBeLessThanOrEqual(390);
    }

    // Sub-nav pills work cleanly inside Life on mobile
    const lifeSubnav = page.getByRole('navigation', { name: 'Life navigation' });
    await lifeSubnav.getByRole('tab', { name: 'Meditation', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Meditation', exact: true })).toBeVisible();
    await expect(
      page.evaluate(() => document.documentElement.scrollWidth),
    ).resolves.toBeLessThanOrEqual(390);
  });
});
