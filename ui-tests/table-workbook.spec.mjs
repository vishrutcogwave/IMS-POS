import { test, expect } from '@playwright/test';
import { uiLogin } from '../playwright.config.mjs';
import fs from 'node:fs';

test('table workbook downloads, uploads, and previews sections in workbook order', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Property ID').fill(uiLogin.tenant);
  await page.getByLabel('Username').fill(uiLogin.email);
  await page.getByLabel('Password').fill(uiLogin.password);
  await page.getByRole('button', { name: 'Sign in' }).click();

  const menu = page.getByRole('button', { name: 'Open navigation' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('button', { name: 'Masters', exact: true }).click();
  await page.locator('#main-content').getByRole('button', { name: 'Tables', exact: true }).click();
  await page.getByRole('button', { name: 'Bulk table upload' }).click();

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Excel layout' }).click();
  const download = await downloadPromise;
  const path = await download.path();
  expect(download.suggestedFilename()).toMatch(/^table-layout-.+\.xlsx$/);
  await page.locator('input[type="file"][accept=".xlsx"]').setInputFiles({
    name: download.suggestedFilename(),
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: fs.readFileSync(path),
  });
  await page.getByRole('button', { name: 'Validate & preview' }).click();

  await expect(page.getByRole('heading', { name: 'Import preview' })).toBeVisible();
  await expect(page.getByText('85 rows', { exact: false })).toBeVisible();
  const previewRows = page.locator('.modal .data-table tbody tr:not(.pagination-table-row)');
  await expect(previewRows.first()).toContainText('VIP1');
  await expect(previewRows.first()).toContainText('VIP');
  for (let pageNumber = 1; pageNumber < 9; pageNumber++) {
    await page.locator('.modal').getByRole('button', { name: 'Next' }).click();
  }
  await expect(previewRows.last()).toContainText('NC10');
  await expect(previewRows.last()).toContainText('NC');
  await expect(page.getByRole('button', { name: 'Import tables' })).toBeEnabled();
  // Preview only: leave the local table master data unchanged.
});
