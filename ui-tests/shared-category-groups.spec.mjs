import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';

test('category master offers primary and additional groups', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Property ID').fill(uiLogin.tenant);
  await page.getByLabel('Username').fill(uiLogin.email);
  await page.getByLabel('Password').fill(uiLogin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Masters', exact: true }).click();
  await page.getByRole('button', { name: 'Categories', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Primary group')).toBeVisible();
  await expect(dialog.getByText('Also show in groups')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
});
