import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';

const pages = [
  'Dashboard', 'Owner Dashboard', 'Tables', 'Bills', 'Kitchen & KOTs', 'Order Display', 'QR Orders',
  'Reports', 'Inventory & Purchases', 'Inventory Reports', 'Masters', 'Utility Settings',
];

async function signIn(page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Property ID').fill(uiLogin.tenant);
  await page.getByLabel('Username').fill(uiLogin.email);
  await page.getByLabel('Password').fill(uiLogin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.nav-item[aria-current="page"]')).toBeAttached();
}

async function openPage(page, title) {
  const menu = page.getByRole('button', { name: 'Open navigation' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('button', { name: title, exact: true }).click();
  await expect(page.locator('.nav-item[aria-current="page"]')).toContainText(title);
  await expect(page.locator('#main-content')).not.toBeEmpty();
  const layout = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    overflowing: [...document.querySelectorAll('body *')]
      .map(element => ({ element: element.tagName.toLowerCase(), className: typeof element.className === 'string' ? element.className : '', text: element.textContent?.trim().slice(0, 40), right: Math.round(element.getBoundingClientRect().right) }))
      .filter(element => element.right > window.innerWidth + 2)
      .slice(0, 8),
  }));
  expect(layout.document, `horizontal overflow on ${title}: ${JSON.stringify(layout)}`).toBeLessThanOrEqual(layout.viewport + 1);
}

for (const viewport of [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'small mobile', width: 320, height: 720 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'desktop', width: 1440, height: 900 },
]) {
  test(`all POS modules render without page overflow at ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await signIn(page);

    for (const title of pages) await openPage(page, title);

    expect(pageErrors, 'browser runtime errors').toEqual([]);
  });
}

for (const width of [320, 390, 768]) {
  test(`purchase order actions fit the viewport at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await signIn(page);
    await openPage(page, 'Inventory & Purchases');
    await page.getByRole('tab', { name: 'Purchases' }).click();
    await page.getByRole('tab', { name: 'Orders' }).click();
    await expect(page.getByRole('heading', { name: 'Purchase orders' })).toBeVisible();

    const rows = page.locator('.purchase-orders-table tbody tr:not(.pagination-table-row)');
    if (await rows.count()) {
      const actionCell = rows.first().locator('td[data-label="Actions"]');
      await expect(actionCell).toBeVisible();
      const box = await actionCell.boundingBox();
      expect(box, 'purchase actions cell should have a visible layout box').not.toBeNull();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
      for (const button of await actionCell.getByRole('button').all()) await expect(button).toBeInViewport();
    } else {
      await expect(page.getByText('No purchase orders')).toBeVisible();
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
}

test('owner dashboard separates live floor from sales and stays responsive', async ({ page }) => {
  await signIn(page);
  await openPage(page, 'Dashboard');
  await expect(page.locator('.owner-live-floor')).toHaveCount(0);
  await openPage(page, 'Owner Dashboard');
  await expect(page.getByRole('heading', { name: 'Bill changes', exact: true })).toBeVisible();
  const liveFloor = page.locator('.owner-live-floor');
  await expect(liveFloor).toBeVisible();
  await expect(liveFloor.getByRole('heading', { name: 'Live floor' })).toBeVisible();
  await expect(liveFloor.locator('.owner-live-table').first()).toBeVisible();
  await expect(liveFloor.locator('.owner-live-table.active').first()).toBeVisible();
  await expect(liveFloor.locator('.owner-live-order li').first()).toBeVisible();

  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const cards = await liveFloor.locator('.owner-live-table').evaluateAll(elements => elements.map(element => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width };
    }));
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every(card => card.left >= 0 && card.right <= width + 1 && card.width > 0)).toBe(true);
  }
});
