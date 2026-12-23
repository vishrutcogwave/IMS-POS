import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';

test('paid bill opens as a receipt and a stale open bill cannot enter settlement', async ({ page }) => {
  const base = {
    order_id: '00000000-0000-4000-8000-000000000010', order_number: 'ORD-QA',
    created_at: '2026-12-23T08:00:00Z', version: 1, subtotal: 100, discount: 0,
    tax: 0, total: 100, balance_due: 0, items: [], payments: [],
  };
  const paid = { ...base, id: '00000000-0000-4000-8000-000000000011', bill_number: 'BILL-PAID-QA',
    status: 'PAID', settled_at: '2026-12-23T08:05:00Z', payments: [{ method: 'CASH', amount: 100 }] };
  const open = { ...base, id: '00000000-0000-4000-8000-000000000012', bill_number: 'BILL-OPEN-QA', status: 'OPEN', balance_due: 100 };
  let paidElsewhere = false;
  await page.route('**/api/bills?*', route => route.fulfill({ json: [paid, open] }));
  await page.route('**/api/bills/' + paid.id, route => route.fulfill({ json: paid }));
  await page.route('**/api/bills/' + open.id, route => route.fulfill({ json: paidElsewhere ? { ...paid, id: open.id, bill_number: open.bill_number } : open }));
  await page.goto('/');
  await page.getByLabel('Property ID').fill(uiLogin.tenant);
  await page.getByLabel('Username').fill(uiLogin.email);
  await page.getByLabel('Password').fill(uiLogin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Bills', exact: true }).click();
  await page.getByRole('button', { name: '#BILL-PAID-QA' }).click();
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Settled receipt')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Settle bill|Record .* payment/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: '#BILL-OPEN-QA' }).click();
  await expect(dialog.getByRole('button', { name: 'Settle bill' })).toBeVisible();
  paidElsewhere = true;
  await dialog.getByRole('button', { name: 'Settle bill' }).click();
  await expect(dialog.getByText('Settled receipt')).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Settle bill|Record .* payment/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: '#BILL-PAID-QA' }).click();
  await expect(dialog.getByText('Settled receipt')).toBeVisible();
});
