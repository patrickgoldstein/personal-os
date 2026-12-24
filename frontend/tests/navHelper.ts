import type { Page } from '@playwright/test';

export type DomainName = 'Today' | 'Learn' | 'Library' | 'Strategy' | 'Life';

export async function openStudioView(page: Page, domain: DomainName, view?: string) {
  const nav = page.getByRole('navigation', { name: 'Application navigation' });
  await nav.getByRole('button', { name: domain, exact: true }).click();
  if (view) {
    const subnav = page.getByRole('navigation', { name: `${domain} navigation` });
    await subnav.getByRole('tab', { name: view, exact: true }).click();
  }
}
