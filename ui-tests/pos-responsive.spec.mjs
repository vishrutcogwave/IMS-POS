import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';
import { createLocalFloorOrder, cleanLocalFloorOrder } from './local-order-fixture.mjs';

test.afterEach(async ({ page }) => cleanLocalFloorOrder(page));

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
    await expect(page.getByRole('heading', { name: 'Purchase orders', exact: true })).toBeVisible();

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
  await createLocalFloorOrder(page);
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

test('day-end email time window and manual range dialog fit narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await signIn(page);
  await openPage(page, 'Masters');
  await page.getByRole('button', { name: 'Day-End Email', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Day-end email/ })).toBeVisible();

  const automatic = page.getByRole('checkbox', { name: 'Automatically email the branch report every day' });
  await automatic.check();
  const start = page.getByLabel('Report start time · branch local');
  const end = page.getByLabel('Report end time · branch local');
  await start.fill('21:00');
  await end.fill('13:00');
  await expect(page.getByText(/continues through midnight into the next day/)).toBeVisible();

  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    for (const control of [start, end]) {
      const box = await control.boundingBox();
      expect(box, 'scheduled time control has a visible box').not.toBeNull();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
    }
  }

  await automatic.uncheck();
  await page.getByRole('button', { name: 'Close Branch & Email' }).click();
  await expect(page.getByRole('heading', { name: 'Close branch and email report?' })).toBeVisible();
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => documentWidth(page)).toBeLessThanOrEqual(width + 1);
    const dialog = page.getByRole('dialog');
    const box = await dialog.boundingBox();
    expect(box, 'manual email dialog has a visible box').not.toBeNull();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
  }
  expect(pageErrors, 'browser runtime errors').toEqual([]);
});

async function documentWidth(page) {
  return page.evaluate(() => document.documentElement.scrollWidth);
}

test('receipt preview keeps five-digit prices and totals intact', async ({ page }) => {
  await signIn(page);
  const bill = { id: 'layout', bill_number: 'TEST-123', order_number: 'TEST', created_at: new Date().toISOString(),
    status: 'PAID', total: 12790.12, subtotal: 12937, discount: 146.88, tax: 0,
    items: [{ name: 'Long name for a bottle', quantity: 1, unit_price: 12937, total: 12790.12 }] };
  await page.route('**/api/bills?*', route => route.fulfill({ json: [bill] }));
  await page.route('**/api/bills/layout', route => route.fulfill({ json: bill }));
  await openPage(page, 'Bills');
  await page.locator('.bills-card tbody button').first().click();
  const amounts = page.locator('.receipt-table tbody .align-right');
  await expect(amounts).toHaveCount(2);
  for (const width of [320, 390, 730, 1440]) {
    await page.setViewportSize({ width, height: 780 });
    expect(await amounts.evaluateAll(cells => cells.every(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      const rect = range.getBoundingClientRect();
      return range.getClientRects().length === 1 && rect.right <= cell.closest('.receipt').getBoundingClientRect().right
        && rect.left >= cell.previousElementSibling.getBoundingClientRect().right - 1;
    })), 'amount alignment at ' + width).toBe(true);
  }
});

test('staff can adjust their own local order and reach KOT and billing controls', async ({ page }) => {
  await signIn(page);
  const order = await createLocalFloorOrder(page);
  await openPage(page, 'Tables');
  await page.getByRole('button', { name: 'Resume latest order at ' + order.table_name, exact: true }).click();
  const cart = page.locator('.cart-pane');
  for (const width of [390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 760 });
    if (width <= 1080) await page.locator('.mobile-cart-toggle').click();
    await expect(cart).toBeVisible();
    await expect(cart.locator('.cart-quantity')).toHaveText('1');
    if (width === 768) {
      await cart.getByRole('button', { name: /^Increase / }).click();
      await expect(cart.locator('.cart-quantity')).toHaveText('2');
      await cart.getByRole('button', { name: /^Decrease / }).click();
      await expect(cart.locator('.cart-quantity')).toHaveText('1');
    }
    for (const name of [/Send KOT/, /Create bill/]) {
      const button = cart.getByRole('button', { name });
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport();
    }
    if (width <= 1080) await page.keyboard.press('Escape');
  }
});

test('all Masters sections stay within the viewport on mobile and desktop', async ({ page }) => {
  const settings = [
    'Branches & outlets', 'Tables', 'Customer page', 'Groups', 'Categories', 'Items', 'Units', 'Taxes',
    'Service charges', 'Payment methods', 'Stewards', 'NC Departments', 'Print Rules', 'Day-End Email',
    'Branch logins & permissions', 'Business',
  ];
  await page.setViewportSize({ width: 320, height: 900 });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await signIn(page);
  await openPage(page, 'Masters');
  const picker = page.getByLabel('Master section');
  await expect(picker.locator('option')).toHaveCount(settings.length);
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const name of settings) {
      if (width <= 1100) {
        await picker.selectOption({ label: name });
        await expect(picker.locator('option:checked')).toHaveText(name);
      } else {
        const tab = page.locator('.settings-tabs').getByRole('button', { name, exact: true });
        await tab.click();
        await expect(tab).toHaveClass(/active/);
      }
      await expect.poll(() => documentWidth(page), name + ' at ' + width).toBeLessThanOrEqual(width + 1);
    }
  }
  expect(pageErrors, 'browser runtime errors while switching Masters sections').toEqual([]);
});

test('every inventory and POS report tab renders without mobile page overflow', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await signIn(page);

  await openPage(page, 'Inventory & Purchases');
  for (const name of ['Stock', 'Recipes', 'Consumption', 'Purchases']) {
    const tab = page.getByRole('tab', { name, exact: true });
    if (!(await tab.isVisible())) continue;
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => documentWidth(page), `Inventory ${name} overflows`).toBeLessThanOrEqual(321);
  }

  await openPage(page, 'Inventory Reports');
  for (const name of ['Stock report', 'Stock movement detail', 'Consumption', 'Purchases']) {
    const tab = page.getByRole('tab', { name, exact: true });
    if (!(await tab.isVisible())) continue;
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => documentWidth(page), `Inventory report ${name} overflows`).toBeLessThanOrEqual(321);
  }

  await openPage(page, 'Reports');
  const picker = page.getByLabel('Report', { exact: true });
  const reportTabs = picker.locator('option');
  const count = await reportTabs.count();
  expect(count, 'all POS report types should be reachable').toBeGreaterThanOrEqual(19);
  for (let index = 0; index < count; index++) {
    const tab = reportTabs.nth(index);
    const name = (await tab.innerText()).trim();
    await picker.selectOption({ index });
    await expect(page.locator('#pos-report-filters h2')).toHaveText(name);
    await expect.poll(() => documentWidth(page), `Report ${name} overflows`).toBeLessThanOrEqual(321);
  }
  expect(pageErrors, 'browser runtime errors while switching inventory and report tabs').toEqual([]);
});

test('customer page supports seven photos with numeric ordering and stays responsive', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await openPage(page, 'Masters');
  await page.locator('#main-content').getByRole('button', { name: 'Customer page', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Featured photos' })).toBeVisible();

  const image = {
    name: 'customer-slide-test.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'),
  };
  const cards = page.locator('.customer-image-card');
  const initialCount = await cards.count();
  expect(initialCount).toBeLessThanOrEqual(7);
  const uploader = page.locator('.customer-image-upload input[type="file"]');
  for (let count = initialCount + 1; count <= 7; count++) {
    await uploader.setInputFiles(image);
    await expect(page.locator('.customer-image-card')).toHaveCount(count);
  }
  await expect(page.getByText('7 / 7', { exact: true })).toBeVisible();
  await expect(page.getByText('Seven images added')).toBeVisible();
  await expect(uploader).toBeDisabled();

  const firstOrder = page.getByRole('spinbutton', { name: 'Image 1 order' });
  await firstOrder.fill('7');
  await firstOrder.press('Enter');
  await expect(page.locator('.customer-page-master [role="status"].notice.success')).toContainText('Image order updated.');
  await expect(page.locator('.customer-image-card')).toHaveCount(7);
  const lastOrder = page.getByRole('spinbutton', { name: 'Image 7 order' });
  await lastOrder.fill('1');
  await lastOrder.press('Enter');
  await expect(page.locator('.customer-page-master [role="status"].notice.success')).toContainText('Image order updated.');
  for (let index = 1; index <= 7; index++) {
    await expect(page.getByRole('spinbutton', { name: `Image ${index} order` })).toHaveValue(String(index));
  }

  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => documentWidth(page), `customer image settings overflow at ${width}px`).toBeLessThanOrEqual(width + 1);
  }

  for (let remaining = 7; remaining > initialCount; remaining--) {
    const firstAddedImagePosition = initialCount + 1;
    await page.getByRole('button', { name: `Remove image ${firstAddedImagePosition}` }).click();
    await expect(page.locator('.customer-image-card')).toHaveCount(remaining - 1);
  }
  expect(pageErrors, 'browser runtime errors on customer page image settings').toEqual([]);
});
