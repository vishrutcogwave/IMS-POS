import { test, expect } from '@playwright/test';

for (const width of [390, 1280]) {
  test(`undo confirmed bar day-end at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const item = { id: 'bottle', name: 'Test bottle', active: true, bottle_ml: 750, store_close: 2,
      opening_ml: 0, issued: 2, returned: 0, consumed_ml: 300, waste_ml: 30, day_end_confirmed: true, loose_ml: null };
    const close = { id: 'close', item_id: item.id, kind: 'CLOSE', draft: false, version: 2,
      consumed_ml: 300, waste_ml: 30, counted_ml: 1170, name: item.name, bottle_ml: 750 };
    let submitted;
    await page.route('**/api/inventory/bar*', async route => {
      if (route.request().method() === 'POST') {
        submitted = route.request().postDataJSON();
        item.day_end_confirmed = false; item.consumed_ml = 0; item.waste_ml = 0;
        close.draft = true; close.version++;
        return route.fulfill({ json: { saved: 1 } });
      }
      return route.fulfill({ json: { items: [item], entries: [close] } });
    });
    await page.goto('/test-fixtures/bar-undo.html');
    await page.getByRole('button', { name: 'Undo day-end', exact: true }).first().click();
    await page.getByRole('checkbox', { name: 'Include' }).check();
    const undo = page.getByRole('button', { name: 'Undo day-end', exact: true }).last();
    await expect(undo).toBeDisabled();
    await page.getByLabel('Reason for undo').fill('Entered by mistake');
    await undo.click();
    await expect(page.getByText('Reopen the selected day-end entries?')).toBeVisible();
    await page.getByRole('button', { name: 'Confirm undo' }).click();
    await expect(page.getByText('Saved bar entries.')).toBeVisible();
    expect(submitted).toMatchObject({ kind: 'UNDO', reason: 'Entered by mistake',
      lines: [{ itemId: 'bottle', expectedMl: 1500, version: 2 }] });
  });
}

test('store-only login sees why issuing is locked without access to close details', async ({ page }) => {
  await page.route('**/api/inventory/bar*', route => route.fulfill({ json: { items: [{ id: 'bottle',
    name: 'Test bottle', active: true, bottle_ml: 750, store_close: 2, day_end_confirmed: true }], entries: [] } }));
  await page.goto('/test-fixtures/bar-undo.html?viewOnly&issuing');
  await expect(page.getByText(/Day-end confirmed — issuing locked/)).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Issue bottles' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo day-end' })).toHaveCount(0);
});
