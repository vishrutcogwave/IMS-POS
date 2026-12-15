import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';
import { createLocalFloorOrder, cleanLocalFloorOrder } from './local-order-fixture.mjs';

const groups = ['Food', 'Bar', 'Juice'];
const items = groups.flatMap((group, g) => Array.from({ length: 8 }, (_, c) =>
  Array.from({ length: 3 }, (_, i) => ({
    id: `${g}-${c}-${i}`, group_id: `g${g}`, group_name: group,
    category_id: `c${g}-${c}`, category_name: `${group} category ${c + 1}`,
    category_sort_order: c, name: `${group} dish ${c + 1}.${i + 1}`,
    description: 'A freshly prepared dish with a longer description.', price: 120,
    available: true, vegetarian: true, variants: [], modifiers: [],
  }))).flat());

for (const width of [320, 390, 768, 1440]) {
  test(`customer menu controls stay reachable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.route('**/api/qr/public/**', async route => {
      const path = new URL(route.request().url()).pathname;
      const body = path.endsWith('/session') ? { authenticated: true, name: 'Test guest' }
        : path.endsWith('/requests') ? []
        : { table_name: 'T01', outlet_name: 'Dining', restaurant_name: 'Test', currency: 'INR', items };
      await route.fulfill({ json: body });
    });
    await page.goto('/q/' + 'A'.repeat(43));
    await expect(page.locator('.qr-menu-item')).toHaveCount(items.length);
    await page.evaluate(() => window.scrollTo(0, 1600));
    await expect.poll(() => page.locator('.qr-menu-controls').evaluate(el => el.getBoundingClientRect().top)).toBeLessThanOrEqual(1);
    await expect(page.getByLabel('Search menu')).toBeInViewport();
    await expect(page.getByRole('navigation', { name: 'Menu groups' })).toBeInViewport();
    await expect(page.getByRole('navigation', { name: 'Menu categories' })).toBeInViewport();
    await page.getByRole('button', { name: 'Bar', exact: true }).click();
    await expect(page.locator('.qr-menu-item')).toHaveCount(24);
    await expect(page.getByRole('button', { name: 'Bar', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByLabel('Search menu').fill('nonexistent dish');
    await expect(page.getByText(/No menu items match/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Food', exact: true })).toBeAttached();
    await page.getByLabel('Clear search').click();
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    const cart = page.getByRole('button', { name: /Open cart with 1 item/ });
    await expect(cart).toBeVisible();
    await cart.click();
    await expect(page.getByRole('dialog', { name: 'Your cart' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(cart).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
  });
}

test('staff ordering controls remain reachable on a phone', async ({ page }) => {
  try {
    await page.setViewportSize({ width: 390, height: 850 });
    await page.goto('/');
    await page.getByLabel('Property ID').fill(uiLogin.tenant);
    await page.getByLabel('Username').fill(uiLogin.email);
    await page.getByLabel('Password').fill(uiLogin.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('.nav-item[aria-current="page"]')).toBeAttached();
    await createLocalFloorOrder(page);
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page.getByRole('button', { name: 'Tables', exact: true }).click();
    await page.locator('.floor-table.in-service .floor-table-actions .table-action').first().click();
    await expect(page.locator('.menu-grid')).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect.poll(() => page.locator('.pos-group-tabs').evaluate(el => el.getBoundingClientRect().top)).toBeLessThanOrEqual(1);
    await expect(page.getByLabel('Search menu items')).toBeInViewport();
    await expect(page.getByLabel('Menu category')).toBeInViewport();
    const category = page.getByLabel('Menu category');
    if (await category.locator('option').count() > 1) {
      await category.selectOption({ index: 1 });
      await expect(category).toHaveValue(await category.locator('option').nth(1).getAttribute('value'));
    }
    await page.getByLabel('Search menu items').fill('naan');
    await expect(page.getByLabel('Search menu items')).toBeFocused();
  } finally {
    await cleanLocalFloorOrder(page);
  }
});
