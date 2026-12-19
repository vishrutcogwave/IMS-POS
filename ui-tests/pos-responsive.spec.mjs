import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';
import { createLocalFloorOrder, cleanLocalFloorOrder } from './local-order-fixture.mjs';

test.afterEach(async ({ page }) => cleanLocalFloorOrder(page));

const pages = [
  'Dashboard', 'Owner Dashboard', 'Tables', 'Open Bill', 'Bills', 'Kitchen & KOTs', 'Order Display', 'QR Orders',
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
      // Long purchase details can push the actions below the fold.
      for (const button of await actionCell.getByRole('button').all()) {
        await button.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - window.innerHeight / 2));
        await expect(button).toBeInViewport();
        const bounds = await button.boundingBox();
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
      }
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

for (const split of [false, true]) test('settled cart uses saved bill totals ' + (split ? 'with splits' : 'with charges'), async ({ page }) => {
  await signIn(page);
  const bill = { id: 'layout', order_id: 'historical', bill_number: 'TEST-123', order_number: 'TEST',
    created_at: new Date().toISOString(), status: 'PAID', total: split ? 18091.95 : 28091.95,
    subtotal: 28383.30, discount: 300, tax: 8.65, items: [] };
  const bills = [bill, { ...bill, id: 'void', status: 'CANCELLED', total: 999 }];
  if (split) bills.push({ ...bill, id: 'second', bill_number: 'TEST-124', total: 10000 });
  await page.route('**/api/bills?*', route => route.fulfill({ json: [bill] }));
  await page.route('**/api/bills/layout', route => route.fulfill({ json: bill }));
  await page.route('**/api/orders/historical', route => route.fulfill({ json: {
    id: 'historical', status: 'SETTLED', order_number: 'TEST', items: [], kots: [], bills,
    subtotal: 26424, total: 26432.75, tax: 8.75, discount: 0, service_mode: 'DINE_IN'
  } }));
  await page.setViewportSize({ width: 360, height: 800 });
  await openPage(page, 'Bills');
  await expect(page.getByRole('button', { name: 'View bill' })).toBeVisible();
  await checkPanels(page, 'Paid bills');
  await page.getByRole('button', { name: 'View bill' }).click();
  await page.getByRole('button', { name: 'View order' }).click();
  const toggle = page.locator('.mobile-cart-toggle');
  await expect(toggle).toContainText('28,091.95');
  await toggle.click();
  await expect(page.locator('.cart-pane .grand-total')).toContainText('28,091.95');
  await expect(page.locator('.cart-pane .totals')).not.toContainText('999.00');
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

async function checkPanels(page, name) {
  const panels = page.locator('.table-scroll:has(> .compact-records), .inventory-tabs, .report-filters, .topbar-left, .outlet-select');
  const overflow = await panels.evaluateAll(nodes => nodes.filter(e => e.clientWidth && e.scrollWidth > e.clientWidth + 2)
    .map(e => [e.className, e.clientWidth, e.scrollWidth]));
  expect.soft(overflow, name).toEqual([]);
}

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
      await checkPanels(page, name + ' at ' + width);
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
    await expect(tab).toBeVisible();
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await checkPanels(page, name);
    await expect.poll(() => documentWidth(page), `Inventory ${name} overflows`).toBeLessThanOrEqual(321);
  }

  await openPage(page, 'Inventory Reports');
  for (const name of ['Stock report', 'Stock movement detail', 'Consumption', 'Purchases']) {
    const tab = page.getByRole('tab', { name, exact: true });
    await expect(tab).toBeVisible();
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await checkPanels(page, name);
    const search = page.getByLabel('Search report results');
    await search.fill('qa-no-result-999999');
    await expect(page.locator('.inventory-reports-page .compact-records')).toHaveCount(0);
    await search.clear();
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
    await expect(page.getByText('Preparing your report…')).toBeHidden();
    await expect(page.locator('.report-type-tabs')).toBeHidden();
    const search = page.getByLabel('Search report results');
    await expect(search).toBeVisible();
    if (name !== 'Table-wise bills' || await page.getByLabel('Table for bill report').inputValue()) {
      await search.fill('qa-no-result-999999');
      await expect(page.getByText('No matching records')).toBeVisible();
      await search.clear();
      await expect(page.getByText('No matching records')).toBeHidden();
    }
    await checkPanels(page, name);
    await expect.poll(() => documentWidth(page), `Report ${name} overflows`).toBeLessThanOrEqual(321);
    if (name === 'All bills' || name === 'Table-wise bills') {
      await page.setViewportSize({ width: 768, height: 900 });
      await checkPanels(page, name + ' on tablet');
      await page.setViewportSize({ width: 320, height: 900 });
    }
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

test('Open Bill manual lines and discount at phone width', async ({ page }) => {
  await page.setViewportSize({width: 320, height: 720});
  await signIn(page);
  await openPage(page, 'Open Bill');
  const form = page.locator('.manual-form');
  await form.getByLabel('Item name').fill('Private event');
  await form.getByLabel('Qty').fill('2');
  await form.getByLabel('Rate', {exact:true}).fill('125');
  await form.getByRole('button',{name:'Add item'}).click();
  await expect(form.getByRole('button',{name:'Generate bill'})).toBeDisabled();
  await form.getByRole('button',{name:'Remove item 2'}).click();
  await form.getByLabel('Discount type').selectOption('PERCENT');
  await form.getByLabel(/Discount · max/).fill('10');
  await expect(form.locator('.manual-summary')).toContainText('25.00');
  await expect(form.getByRole('button',{name:'Bill & settle'})).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
});

test('Bill & settle opens the generated manual bill without recording payment', async ({page}) => {
  await signIn(page);
  await openPage(page, 'Open Bill');
  const session = await (await page.request.get('/api/auth/me')).json();
  const form = page.locator('.manual-form');
  await form.getByLabel('Item name').fill('Local manual billing test');
  await form.getByLabel('Rate', {exact:true}).fill('150');
  const pending = page.waitForResponse(r => r.url().endsWith('/api/open-bills') && r.request().method() === 'POST');
  await form.getByRole('button',{name:'Bill & settle'}).click();
  const response = await pending;
  expect(response.ok()).toBeTruthy();
  const bill = await response.json();
  try {
    await expect(page.getByRole('heading',{ name:'Settle bill' })).toBeVisible();
    await expect(page.getByRole('dialog')).toContainText(bill.bill_number);
  } finally {
    const cancelled = await page.request.post('/api/bills/' + bill.id + '/cancel', {
      headers: { 'X-CSRF-Token': session.csrfToken, Origin: new URL(page.url()).origin, 'Idempotency-Key': randomUUID() },
      data: { version:bill.version, reason:'Local Open Bill UI test cleanup' }
    });
    expect(cancelled.ok()).toBeTruthy();
  }
});

test('Table Activity keeps long payments in a readable detail dialog', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/reports/table-activity**', route => route.fulfill({ json: {
    page: 0, size: 25, totalElements: 1, totals: { row_count: 1 },
    rows: [{ created_at: new Date().toISOString(), action: 'BILL_SETTLE', entity_type: 'Bill',
      staff_name: 'Test cashier', reason: 'Test', details: { number: 'BILL-123', payments: [
        { method: 'UPI', amount: 756.93, reference: 'LongReference'.repeat(10) }] }, branch: 'Main branch' }]
  } }));
  await openPage(page, 'Reports');
  await page.locator('#pos-report-tab-table-activity').click();
  const view = page.getByRole('button', { name: 'View details' });
  await page.getByLabel('Search report results').fill('UPI');
  for (const format of ['PDF', 'Excel']) {
    const [download, request] = await Promise.all([
      page.waitForEvent('download'),
      page.waitForRequest(req => req.url().includes('/reports/table-activity') && new URL(req.url()).searchParams.get('size') === '200'),
      page.getByRole('button', { name: 'Download ' + format }).click(),
    ]);
    expect(new URL(request.url()).searchParams.get('search')).toBe('UPI');
    expect(await download.failure()).toBeNull();
  }
  for (const width of [1440, 768, 320]) {
    await page.setViewportSize({ width, height: 850 });
    await expect(view).toBeVisible();
    await expect(page.getByText('BILL-123')).toBeHidden();
    await view.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('BILL-123');
    await expect(dialog).toContainText('UPI');
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('bar counter mobile closing calculation and Excel reports', async ({page}) => {
  await page.setViewportSize({width:320,height:760});
  await signIn(page);
  const bottle = {id:randomUUID(), name:'Sample whisky 750', active:true, bottle_ml:750, minimum_bottles:2, store_open:5, store_close:2, adjustments:0, purchased:0, supplier_returns:0, opening_ml:0, issued:3, returned:0, consumed_ml:0, waste_ml:0};
  await page.route('**/api/inventory/bar?*', route=>route.fulfill({json:{items:[bottle],entries:[]}}));
  await openPage(page,'Inventory & Purchases');
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('Main Bar').click();
  await expect(page.getByLabel('Capacity (ml)')).toBeVisible();
  await expect(page.getByRole('tab',{name:'Recipes'})).toHaveCount(0);
  await page.getByRole('tab',{name:'Issue bottles'}).click();
  await expect(button('Post issue')).toBeVisible();
  await button('Bar Counter').click();
  await expect(page.getByText('Issue bottles',{exact:true})).toHaveCount(0);
  await button('Day-end').click();
  await expect(page.getByLabel('Entry method')).toHaveCount(0);
  await expect(page.getByLabel('Consumed ml')).toHaveCount(0);
  await page.getByLabel('Full bottles').fill('1');
  await page.getByRole('spinbutton',{name:'Loose ml'}).fill('270');
  await page.getByLabel('Waste ml').fill('30');
  await expect(page.getByText('1200 ml consumed · 1020 ml left')).toBeVisible();
  await expect(button('Confirm day-end')).toBeDisabled();
  await page.getByLabel(/Remarks/).fill('Spill');
  await expect(button('Confirm day-end')).toBeEnabled();
  await page.getByLabel('Waste ml').fill('0');
  await page.getByLabel('Loose ml').fill('1501');
  await expect(page.getByText(/Closing stock plus waste exceeds/)).toBeVisible();
  await expect(button('Save draft')).toBeDisabled();
  await page.getByLabel('Loose ml').fill('1500');
  await expect(page.getByText('0 ml consumed', {exact:false})).toBeVisible();
  await expect(button('Confirm day-end')).toBeEnabled();
  await expect.poll(()=>documentWidth(page)).toBeLessThanOrEqual(321);
  await openPage(page,'Inventory Reports');
  await button('Bar reports').click();
  await page.getByRole('combobox',{name:'Bar report',exact:true}).selectOption('Reconciliation');
  await expect(page.locator('tbody').getByText('Sample whisky 750')).toBeVisible();
  await expect.poll(()=>documentWidth(page)).toBeLessThanOrEqual(321);
  const download = page.waitForEvent('download');
  await button('Export Excel').click();
  expect((await download).suggestedFilename()).toMatch(/xlsx$/);
});

test('opening stock Excel templates separate examples, validate rows and require confirmation',async({page})=>{
  const {default:ExcelJS}=await import('../frontend/node_modules/exceljs/excel.js');
  await page.setViewportSize({width:320,height:760});
  await signIn(page);
  await openPage(page,'Inventory & Purchases');
  const posts=[];
  await page.route('**/api/inventory/opening-stock/import',route=>{
    posts.push(route.request().postDataJSON());
    if(process.env.STOCK_LIVE_QA==='yes')return route.continue();
    return route.fulfill({json:{imported:1}});
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const upload=page.locator('.inventory-upload input[type=file]');
  for(const area of ['Kitchen','Main Bar']){
    const store=area==='Main Bar';
    await button(area).click();
    const pending=page.waitForEvent('download');
    await button('Download '+area+' Excel template').click();
    const file=await pending;
    const book=new ExcelJS.Workbook();
    await book.xlsx.readFile(await file.path());
    expect(book.getWorksheet('Example').getRow(2).values.slice(1)).toEqual(store?['Royal Stag',750,12,650,3]:['Basmati Rice','kg',25,85]);
    const sheet=book.getWorksheet(area);
    expect(sheet.rowCount).toBe(1);
    const send=async()=>upload.setInputFiles({name:file.suggestedFilename(),mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:await book.xlsx.writeBuffer()});
    await expect(upload).toBeEnabled();
    await send();
    await expect(page.getByText(/example is for reference only/i)).toBeVisible();
    const item='Excel '+randomUUID();
    sheet.getRow(4).values=store?[item,750,1.5,650,3]:[item,'kg',-1,85];
    await send();
    await expect(page.getByText(/Row 4 ·/)).toBeVisible();
    sheet.getCell('C4').value=store?12:2.5;
    await send();
    await expect(page.locator('.inventory-import-preview')).toContainText(item);
    await expect.poll(()=>documentWidth(page)).toBeLessThanOrEqual(321);
    expect(posts.length).toBe(store?1:0);
    await button('Add opening stock (1)').click();
    await expect(page.locator('.inventory-import-preview')).toHaveCount(0);
    expect(posts.at(-1).area).toBe(store?'MAIN_BAR':'KITCHEN');
    expect(posts.at(-1).rows).toEqual([{rowNumber:4,name:item,baseUnit:store?'bottle':'kg',quantity:store?12:2.5,unitCost:store?650:85,...(store?{bottleMl:750,minimumBottles:3}:{})}]);
  }
  await button('Bar Counter').click();
  await expect(upload).toHaveCount(0);
  if(process.env.STOCK_LIVE_QA==='yes'){
    await expect(page.getByText(/Counter 0 ml/)).toBeVisible();
    await button('Main Bar').click();
    await page.getByRole('tab',{name:'Issue bottles'}).click();
    await expect(page.getByText(/Store 12 bottles/)).toBeVisible();
    await page.getByRole('spinbutton',{name:'Issue bottles'}).fill('3');
    await button('Post issue').click();
    await expect(page.getByText(/Store 9 bottles/)).toBeVisible();
    await button('Bar Counter').click();
    await expect(page.getByText(/Counter 2250 ml/)).toBeVisible();
  }
});

if(process.env.STOCK_LIVE_QA==='yes') test('real inventory area logins',async({browser})=>{
  for(const [staff,area] of [['kitchen','Kitchen'],['store','Main Bar'],['counter','Bar Counter']]){
    const page=await browser.newPage({viewport:{width:390,height:844}});
    const errors=[];
    page.on('response',r=>{if(r.url().includes('/api/inventory')&&r.status()>=400)errors.push(r.url());});
    await page.goto('/');
    await page.getByLabel('Property ID').fill(uiLogin.tenant);
    await page.getByLabel('Username').fill(staff+'-'+uiLogin.email);
    await page.getByLabel('Password').fill(uiLogin.password);
    await page.getByRole('button',{name:'Sign in'}).click();
    await expect(page.locator('.bar-areas button')).toHaveCount(1);
    await expect(page.locator('.bar-areas button')).toHaveText(area);
    await expect(page.getByRole('tab',{name:'Issue bottles'})).toHaveCount(staff==='store'?1:0);
    if(staff==='store'){
      await page.getByRole('tab',{name:'Issue bottles'}).click();
      await page.getByRole('spinbutton',{name:'Issue bottles'}).fill('1');
      await page.getByRole('button',{name:'Post issue'}).click();
      await expect(page.getByText(/Store 8 bottles/)).toBeVisible();
    }else if(staff==='counter'){
      await expect(page.getByText(/Counter 3000 ml/)).toBeVisible();
      await expect(page.getByText(/Store [0-9]+ bottles/)).toHaveCount(0);
      await page.getByRole('button',{name:'Acknowledge'}).first().click();
      await expect(page.getByText(/Received by counter/i)).toBeVisible();
    }else await expect(page.getByRole('tab',{name:'Recipes'})).toBeVisible();
    await openPage(page,'Inventory Reports');
    if(staff!=='kitchen'){
      if(staff==='store')await page.getByRole('button',{name:'Bar reports'}).click();
      const choices=page.getByRole('combobox',{name:'Bar report',exact:true});
      await expect(choices).toBeVisible();
      await expect(choices.locator('option')).toHaveCount(staff==='store'?3:6);
    }
    expect(errors).toEqual([]);
    await page.close();
  }
});

test('owner can independently select inventory areas on a mobile branch login',async({page})=>{
  await page.setViewportSize({width:320,height:850});
  await signIn(page);
  await openPage(page,'Masters');
  await page.getByLabel('Master section').selectOption({label:'Branch logins & permissions'});
  await page.getByRole('button',{name:'Create branch login'}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByRole('checkbox',{name:/Customize this login/}).check();
  const box=name=>dialog.getByRole('checkbox',{name,exact:true});
  await box('Kitchen inventory access').uncheck();
  await box('Main Bar access').uncheck();
  await box('Bar Counter access').check();
  await box('Acknowledge bar issues').check();
  await expect(box('Kitchen inventory access')).not.toBeChecked();
  await expect(box('Main Bar access')).not.toBeChecked();
  await expect(box('Bar Counter access')).toBeChecked();
  await expect.poll(()=>documentWidth(page)).toBeLessThanOrEqual(321);
});

test('bar counter preserves combined loose ml through draft, confirmation and correction',async({page})=>{
  await signIn(page);
  const item={id:randomUUID(),name:'Sample 300',active:true,bottle_ml:300,opening_ml:0,issued:100,returned:0,consumed_ml:0,waste_ml:0};
  const entries=[],posts=[];
  await page.route('**/api/inventory/bar?*',route=>route.fulfill({json:{items:[item],entries}}));
  await page.route('**/api/inventory/bar',route=>{
    const body=route.request().postDataJSON();
    posts.push(body);
    const line=body.lines[0];
    const draft=body.kind==='DRAFT';
    const counted=line.fullBottles*300+line.looseMl;
    entries[0]={kind:'CLOSE',item_id:item.id,version:posts.length,draft,counted_ml:counted,loose_ml:line.looseMl,consumed_ml:30000-counted,waste_ml:0};
    if(!draft) Object.assign(item,{consumed_ml:30000-counted,loose_ml:line.looseMl});
    return route.fulfill({json:{saved:1}});
  });
  await openPage(page,'Inventory & Purchases');
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('Bar Counter').click();
  await button('Day-end').click();
  await page.getByLabel('Full bottles').fill('5');
  await page.getByLabel('Loose ml').fill('600');
  await expect(page.getByText(/27900 ml consumed.*2100 ml left/)).toBeVisible();
  await button('Save draft').click();
  await expect(page.getByText(/Draft.*27900 ml consumed/)).toBeVisible();
  await expect(page.getByLabel('Full bottles')).toHaveValue('5');
  await expect(page.getByLabel('Loose ml')).toHaveValue('600');
  await page.getByLabel('Include').check();
  await button('Confirm day-end').click();
  await expect(page.getByText(/Counter 2100 ml.*5 full.*600 loose ml/)).toBeVisible();
  await button('Correct day-end').click();
  await expect(page.getByLabel('Loose ml')).toHaveValue('600');
  await page.getByLabel('Loose ml').fill('590');
  await expect(button('Save correction')).toBeDisabled();
  await page.getByLabel(/Correction reason/).fill('Recount');
  await button('Save correction').click();
  await expect(page.getByText(/Counter 2090 ml.*5 full.*590 loose ml/)).toBeVisible();
  expect(posts.map(p=>p.kind)).toEqual(['DRAFT','CONFIRM','EDIT']);
  expect(posts[1].lines[0]).toEqual({itemId:item.id,expectedMl:30000,version:1,fullBottles:5,looseMl:600,wasteMl:0});
});
