import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';
import { createLocalFloorOrder, cleanLocalFloorOrder } from './local-order-fixture.mjs';

test.afterEach(async ({ page }) => cleanLocalFloorOrder(page));
test('open category entry validates and adds a custom line', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Property ID').fill(uiLogin.tenant);
  await page.getByLabel('Username').fill(uiLogin.email);
  await page.getByLabel('Password').fill(uiLogin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.nav-item[aria-current="page"]')).toBeAttached();
  const order = await createLocalFloorOrder(page);
  await page.getByRole('button', { name: 'Tables', exact: true }).click();
  await page.getByRole('button', { name: 'Resume latest order at ' + order.table_name }).click();
  await page.getByRole('button', { name: /^\+ Open / }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Item name').fill('QA custom platter');
  await dialog.getByLabel('Rate', { exact: true }).fill('125');
  await dialog.getByLabel('Quantity').fill('2');
  await dialog.getByLabel('Special instructions').fill('Less spicy');
  await expect(dialog.getByText(/Total including tax/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Add to order' }).click();
  await expect(page.getByText('QA custom platter', { exact: true }).first()).toBeVisible();
});
