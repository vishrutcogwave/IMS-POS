import { test, expect } from '@playwright/test';

for (const width of [390, 1280]) {
  test(`enter bottle and additional ml consumption at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const item = { id: 'bottle', name: 'Test whisky', active: true, bottle_ml: 750,
      store_close: 2, opening_ml: 0, issued: 10, returned: 0, consumed_ml: 0, waste_ml: 0 };
    const submissions = [];
    await page.route('**/api/inventory/bar*', async route => {
      if (route.request().method() === 'POST') {
        submissions.push(route.request().postDataJSON());
        return route.fulfill({ json: { saved: 1 } });
      }
      return route.fulfill({ json: { items: [item], entries: [] } });
    });
    await page.goto('/test-fixtures/bar-undo.html');
    await page.getByRole('button', { name: 'Day-end', exact: true }).click();
    await expect(page.getByLabel('Entry method')).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Include' }).check();
    await page.getByLabel('Bottles consumed').fill('2');
    await page.getByLabel('Additional ml consumed').fill('750');
    await expect(page.getByText('Additional ml must be less than one bottle.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirm day-end' })).toBeDisabled();
    await page.getByLabel('Additional ml consumed').fill('150');
    await page.getByLabel('Waste ml').fill('30');
    await expect(page.getByText('1650 ml consumed · 5820 ml remaining')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirm day-end' })).toBeDisabled();
    await page.getByLabel('Remarks · required for waste').fill('Spillage');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Saved bar entries.')).toBeVisible();
    expect(submissions[0]).toMatchObject({ kind: 'DRAFT', reason: 'Spillage',
      lines: [{ itemId: 'bottle', expectedMl: 7500, consumedMl: 1650, wasteMl: 30, version: 0 }] });
    expect(submissions[0].lines[0]).not.toHaveProperty('countedMl');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('correction restores bottle and ml inputs and rejects excess stock', async ({ page }) => {
  const item = { id: 'bottle', name: 'Test whisky', active: true, bottle_ml: 750,
    store_close: 2, opening_ml: 0, issued: 10, returned: 0, consumed_ml: 1650, waste_ml: 30, day_end_confirmed: true };
  const close = { id: 'close', item_id: 'bottle', kind: 'CLOSE', draft: false, version: 2,
    consumed_ml: 1650, waste_ml: 30, counted_ml: null, name: item.name, bottle_ml: 750 };
  let submitted;
  await page.route('**/api/inventory/bar*', async route => {
    if (route.request().method() === 'POST') {
      submitted = route.request().postDataJSON();
      return route.fulfill({ json: { saved: 1 } });
    }
    return route.fulfill({ json: { items: [item], entries: [close] } });
  });
  await page.goto('/test-fixtures/bar-undo.html');
  await page.getByRole('button', { name: 'Correct day-end' }).click();
  await page.getByRole('checkbox', { name: 'Include' }).check();
  await expect(page.getByLabel('Bottles consumed')).toHaveValue('2');
  await expect(page.getByLabel('Additional ml consumed')).toHaveValue('150');
  await page.getByLabel('Bottles consumed').fill('11');
  await expect(page.getByRole('alert')).toContainText('Check quantities');
  await page.getByLabel('Bottles consumed').fill('3');
  await expect(page.getByRole('button', { name: 'Save correction' })).toBeDisabled();
  await page.getByLabel('Correction reason').fill('Corrected consumption');
  await page.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByText('Saved bar entries.')).toBeVisible();
  expect(submitted).toMatchObject({ kind: 'EDIT', reason: 'Corrected consumption',
    lines: [{ itemId: 'bottle', expectedMl: 7500, consumedMl: 2400, wasteMl: 30, version: 2 }] });
});

test('waste entry is hidden without permission', async ({ page }) => {
  await page.route('**/api/inventory/bar*', route => route.fulfill({ json: { items: [{
    id: 'bottle', name: 'Test whisky', active: true, bottle_ml: 750,
    store_close: 2, opening_ml: 0, issued: 2, returned: 0, consumed_ml: 0, waste_ml: 0
  }], entries: [] } }));
  await page.goto('/test-fixtures/bar-undo.html?noWaste');
  await page.getByRole('button', { name: 'Day-end', exact: true }).click();
  await expect(page.getByLabel('Waste ml')).toHaveCount(0);
});

test('consumption report displays bottle equivalents and additional ml', async ({ page }) => {
  await page.route('**/api/inventory/bar*', route => route.fulfill({ json: {
    items: [{ id: 'bottle', name: 'Test whisky', bottle_ml: 750, opening_ml: 0,
      issued: 10, returned: 0, consumed_ml: 1650, waste_ml: 30 }],
    entries: [{ id: 'close', item_id: 'bottle', kind: 'CLOSE', draft: false,
      business_date: '2026-12-19', document_no: 'CLOSE-1', name: 'Test whisky', bottle_ml: 750,
      consumed_ml: 1650, waste_ml: 30, staff: 'Tester', updated_at: '2026-12-19T12:00:00Z' }]
  } })); 
  await page.goto('/test-fixtures/bar-undo.html?reports');
  await page.getByLabel('Bar report').selectOption('Consumption');
  await expect(page.getByRole('columnheader', { name: 'consumed bottles' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'consumed additional ml' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'Test whisky' });
  await expect(row.getByRole('cell').nth(4)).toHaveText('2');
  await expect(row.getByRole('cell').nth(5)).toHaveText('150');
});
