import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';
import { createLocalFloorOrder, cleanLocalFloorOrder } from './local-order-fixture.mjs';

test.afterEach(async ({ page }) => cleanLocalFloorOrder(page));

test('staff menu photos and SVG fallbacks stay aligned at phone, tablet and desktop widths', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Property ID').fill(uiLogin.tenant);
  await page.getByLabel('Username').fill(uiLogin.email);
  await page.getByLabel('Password').fill(uiLogin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.nav-item[aria-current="page"]')).toBeAttached();
  await createLocalFloorOrder(page);
  await page.getByRole('button', { name: 'Tables', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Tables' })).toBeVisible();

  const runningTable = page.locator('.floor-table.in-service .floor-table-actions .table-action').first();
  await expect(runningTable).toBeVisible();
  await runningTable.click();
  await expect(page.locator('.menu-grid')).toBeVisible();
  await expect(page.locator('.menu-item-image-fallback').first()).toBeVisible();
  await expect(page.locator('.veg-filter, .diet-mark')).toHaveCount(0);
  const staffPhoto = page.locator('img.pos-menu-item-image').first();
  await expect(staffPhoto).toBeAttached();
  const staffFallbacks = await page.locator('.pos-menu-item-image.menu-item-image-fallback').count();
  await staffPhoto.evaluate(image => image.dispatchEvent(new Event('error')));
  await expect(page.locator('.pos-menu-item-image.menu-item-image-fallback')).toHaveCount(staffFallbacks + 1);

  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.menu-item')];
      const boxes = cards.map(card => {
        const image = card.querySelector('.pos-menu-item-image');
        const rect = card.getBoundingClientRect();
        const imageRect = image?.getBoundingClientRect();
        return { top: Math.round(rect.top), height: Math.round(rect.height), imageHeight: Math.round(imageRect?.height ?? 0) };
      });
      return {
        width: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        count: cards.length,
        fallbackCount: document.querySelectorAll('.menu-item-image-fallback').length,
        imageHeights: [...new Set(boxes.map(box => box.imageHeight))],
        rows: [...new Set(boxes.map(box => box.top))].map(top => [...new Set(boxes.filter(box => box.top === top).map(box => box.height))]),
      };
    });
    expect(layout.documentWidth, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
    expect(layout.count).toBeGreaterThan(0);
    expect(layout.fallbackCount).toBeGreaterThan(0);
    expect(layout.imageHeights, `uneven photo/fallback areas at ${width}px`).toEqual([104]);
    expect(layout.rows.every(row => row.length === 1), `cards in each row should align at ${width}px: ${JSON.stringify(layout.rows)}`).toBe(true);
  }
  expect(pageErrors, 'browser runtime errors').toEqual([]);
});

test('customer QR menu shows item photos and SVG defaults without narrow-screen overflow', async ({ page }) => {
  const token = 'NmX6VcpoC8FB4w_W1luFSgUroXoxQ175yz7ffaAai6k';
  await page.goto(`/q/${token}`);
  await page.getByLabel('Your name').fill('Menu Layout QA');
  await page.getByLabel('Mobile number').fill('0000000000');
  await page.getByRole('button', { name: 'Continue to menu' }).click();
  await expect(page.locator('.qr-menu-item').first()).toBeVisible();
  await expect(page.locator('.qr-diet-tag, .diet-mark')).toHaveCount(0);
  await expect(page.locator('.qr-menu-item-image').first()).toBeVisible();
  expect(await page.locator('.qr-menu-item').count()).toBe(13);
  expect(await page.locator('.qr-menu-item-image.menu-item-image-fallback').count()).toBeGreaterThan(0);
  const customerPhoto = page.locator('img.qr-menu-item-image').first();
  await expect(customerPhoto).toBeAttached();
  const customerFallbacks = await page.locator('.qr-menu-item-image.menu-item-image-fallback').count();
  await customerPhoto.evaluate(image => image.dispatchEvent(new Event('error')));
  await expect(page.locator('div.qr-menu-item-image.menu-item-image-fallback')).toHaveCount(customerFallbacks + 1);

  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await page.evaluate(() => ({
      width: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      items: document.querySelectorAll('.qr-menu-item').length,
      imageAreas: [...document.querySelectorAll('.qr-menu-item-image')].map(image => Math.round(image.getBoundingClientRect().width)),
      header: (() => {
        const rect = selector => {
          const element = document.querySelector(selector);
          if (!element || getComputedStyle(element).display === 'none') return null;
          const box = element.getBoundingClientRect();
          return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
        };
        return { mark: rect('.qr-restaurant-mark'), copy: rect('.qr-restaurant-copy'), table: rect('.qr-table-pill'), logout: rect('.qr-guest-logout') };
      })(),
    }));
    expect(layout.documentWidth, `customer menu horizontal overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
    expect(layout.items).toBe(13);
    expect(new Set(layout.imageAreas).size, `inconsistent QR thumbnail widths at ${width}px`).toBe(1);
    if (width <= 600) {
      expect(layout.header.mark.right).toBeLessThanOrEqual(layout.header.copy.left + 1);
      expect(layout.header.copy.bottom).toBeLessThanOrEqual(layout.header.table.top + 1);
      expect(layout.header.table.right).toBeLessThanOrEqual(width + 1);
      expect(layout.header.logout.right).toBeLessThanOrEqual(width + 1);
      if (width > 360) expect(layout.header.table.right).toBeLessThanOrEqual(layout.header.logout.left + 1);
      else expect(layout.header.table.bottom).toBeLessThanOrEqual(layout.header.logout.top + 1);
    }
  }
});
