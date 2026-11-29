'use strict';

const AxeBuilder = require('@axe-core/playwright').default;
const { expect, test } = require('@playwright/test');

function uniqueName() {
  return `PW ${Date.now()} ${Math.floor(Math.random() * 10_000)}`;
}

test.describe('operations dashboard', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Operations dashboard/);
  });

  test('renders health for the edge and every service', async ({ page }) => {
    const health = page.locator('#health');
    await expect(health.locator('.kv')).toBeVisible();
    await expect(health).toContainText('nginx');
    await expect(health).toContainText('productos');
    await expect(health).toContainText('ordenes');
    await expect(health).toContainText('stock');
    await expect(health).not.toContainText('cannot reach the API');
  });

  test('creates a product and shows the ledger-backed stock', async ({ page }) => {
    const name = uniqueName();

    await page.fill('#prod-nombre', name);
    await page.fill('#prod-precio', '12.50');
    await page.fill('#prod-stock', '4');
    await page.locator('#prodForm button[type="submit"]').click();

    await expect(page.locator('#toast')).toContainText(/created id/);
    const row = page.locator('#prodTable tbody tr', { hasText: name });
    await expect(row).toBeVisible();
    await expect(row).toContainText('4');
  });

  test('has no serious WCAG A/AA violations', async ({ page }) => {
    await expect(page.locator('#health .kv')).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();

    const serious = results.violations.filter(violation =>
      ['serious', 'critical'].includes(violation.impact)
    );
    const summary = serious.map(violation => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes.map(node => node.target),
    }));
    expect(serious, JSON.stringify(summary, null, 2)).toEqual([]);
  });

  test('works at a 360 px viewport without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.reload();
    await expect(page.locator('#health .kv')).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
