import { expect, test, type Page } from '@playwright/test';

// Same bootstrap account as compose.spec.ts; override with MEMOAR_E2E_*.
const email = process.env.MEMOAR_E2E_EMAIL ?? 'owner@memoar.local';
const password = process.env.MEMOAR_E2E_PASSWORD ?? 'local-stack-password-change-me';

async function signIn(page: Page): Promise<void> {
  await page.goto('/timeline');
  const heading = page.getByRole('heading', { name: 'Sign in' });
  if (await heading.isVisible()) {
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: /^Sign in/ }).click();
  }
  await expect(page.locator('.app-shell')).toBeVisible();
}

/**
 * Text that does not fit is text nobody can read.
 *
 * The capture column of the machines table was once a fixed 40px track, and
 * the "Capture on" label in it rendered as "Captur". Every other gate here
 * reads source or markup; this is the one that lays anything out.
 */
test.describe('what the layout actually renders', () => {
  test('never clips a cell, and never scrolls the page sideways', async ({ page }) => {
    await signIn(page);
    await page.goto('/machines');
    await expect(page.getByRole('heading', { name: 'Machines', level: 1 })).toBeVisible();

    // Machines open by default. Open any the reader may have closed, waiting
    // for them to arrive rather than reading an empty list too early.
    await expect(page.locator('.machine').first(), 'no machines rendered').toBeVisible();
    const collapsed = page.getByRole('button', { name: /^Expand / });
    for (let remaining = await collapsed.count(); remaining > 0; remaining -= 1) {
      await collapsed.first().click();
    }

    // Without a source row this test would pass by checking nothing.
    const badges = page.locator('.source-row:not(.source-head) .badge');
    await expect(badges.first(), 'no source rows rendered, so nothing was checked').toBeVisible();

    for (const badge of await badges.all()) {
      const clipped = await badge.evaluate((node) => {
        const cell = node as HTMLElement;
        return { text: cell.textContent ?? '', overflow: cell.scrollWidth - cell.clientWidth };
      });
      expect(clipped.overflow, `"${clipped.text}" is cut off by ${clipped.overflow}px`).toBeLessThanOrEqual(1);
    }

    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(sideways, 'the page scrolls horizontally, so a column is wider than the window').toBeLessThanOrEqual(1);
  });

  test('fits mobile, tablet, split pane and desktop widths', async ({ page }) => {
    await signIn(page);
    const sizes = [
      [320, 568], [375, 667], [390, 844], [430, 932], [667, 375],
      [760, 800], [761, 800], [768, 1024], [1024, 768], [1099, 768],
      [1100, 768], [1280, 720], [1440, 900], [1920, 1080], [2560, 1440],
    ] as const;
    for (const path of ['/timeline', '/projects', '/memory', '/agents', '/search', '/teams', '/machines', '/settings', '/import']) {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      if (path === '/timeline') await expect(page.getByRole('combobox', { name: 'Filter by agent' })).toBeVisible();
      if (path === '/machines') await expect(page.locator('.machine').first()).toBeVisible();
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        const overflow = await page.evaluate(() => {
          const root = document.documentElement;
          const elements = [...document.querySelectorAll<HTMLElement>('.list-toolbar, .session-row-meta, .settings-content, .source-table, .stat-detail, .section-head, .chips')];
          return Math.max(...[root, ...elements].map((node) => node.scrollWidth - node.clientWidth));
        });
        expect(overflow, `${path} at ${width} × ${height}`).toBeLessThanOrEqual(1);
      }
    }
  });

  test('memory session choices fit inside the phone dialog', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await signIn(page);
    await page.goto('/memory');
    await page.getByRole('button', { name: 'Add facts', exact: true }).click();
    const source = page.locator('.fact-source');
    await expect(source).toBeVisible();
    await expect(source.getByLabel('From session')).toBeEnabled();
    expect(await source.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  });

  test('mobile navigation keeps focus in the open drawer and restores it on Escape', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page);
    const trigger = page.getByRole('button', { name: 'Open navigation' });
    const navigation = page.getByRole('navigation', { name: 'Sections' });
    await expect(navigation).toBeHidden();
    await trigger.click();
    await expect(navigation).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close navigation' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(navigation).toBeHidden();
    await expect(trigger).toBeFocused();
    await page.locator('.topbar-search').click();
    await expect(page.locator('.search-box input')).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 720 });
    await expect(page.locator('.workspace-shell')).not.toHaveAttribute('inert');
  });
});
