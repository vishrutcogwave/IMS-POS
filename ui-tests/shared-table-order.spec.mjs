import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';
import { createLocalFloorOrder, cleanLocalFloorOrder } from './local-order-fixture.mjs';

test.afterEach(async ({ page }) => cleanLocalFloorOrder(page));

test('occupied tables resume the shared order without a start-new action', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Property ID').fill(uiLogin.tenant);
  await page.getByLabel('Username').fill(uiLogin.email);
  await page.getByLabel('Password').fill(uiLogin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.nav-item[aria-current="page"]')).toBeAttached();
  const order = await createLocalFloorOrder(page);
  await page.getByRole('button', { name: 'Tables', exact: true }).click();
  const table = page.locator('.floor-table.in-service').filter({ has: page.getByRole('button', { name: `Resume latest order at ${order.table_name}` }) });
  await expect(table).toBeVisible();
  await expect(table.getByRole('button', { name: /start new order/i })).toHaveCount(0);
  await table.getByRole('button', { name: /Resume order/ }).click();
  await expect(page.getByText(`#${order.order_number}`, { exact: true }).first()).toBeVisible();
});
