import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';

test('item master exposes shared category assignments', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Property ID').fill(uiLogin.tenant);
  await page.getByLabel('Username').fill(uiLogin.email);
  await page.getByLabel('Password').fill(uiLogin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Masters', exact: true }).click();
  await page.getByRole('button', { name: 'Items', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Primary category')).toBeVisible();
  await expect(dialog.getByText('Also show in categories')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
});
