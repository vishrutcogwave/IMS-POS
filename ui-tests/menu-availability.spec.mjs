import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';

test('category and item availability controls are visible in outlet masters', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Property ID').fill(uiLogin.tenant);
  await page.getByLabel('Username').fill(uiLogin.email);
  await page.getByLabel('Password').fill(uiLogin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Masters', exact: true }).click();
  await page.getByRole('button', { name: 'Categories', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  const available = dialog.getByRole('checkbox', { name: 'Available for ordering' });
  await expect(available).toBeVisible();
  await available.setChecked(!(await available.isChecked()));
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
  await page.getByRole('button', { name: 'Items', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await expect(page.getByRole('dialog').getByRole('checkbox', { name: 'Available for ordering' })).toBeVisible();
});
