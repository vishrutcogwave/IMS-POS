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
  await expect(dialog.getByRole('checkbox', { name: 'Vegetarian', exact: true })).toHaveCount(0);
});

test('item workbook keeps option columns aligned for current and older templates', async ({ page }) => {
  await page.goto('/');
  const download = page.waitForEvent('download');
  await page.evaluate(async () => {
    const { exportMenuWorkbook } = await import('/src/menuWorkbook.ts');
    await exportMenuWorkbook([], [], [], [], [], 'items', true);
  });
  const workbook = await download;
  const { Workbook } = (await import('../frontend/node_modules/exceljs/excel.js')).default;
  const book = new Workbook();
  await book.xlsx.readFile(await workbook.path());
  const sheet = book.getWorksheet('Items');
  const headers = sheet.getRow(1).values.slice(1);
  expect(headers).not.toContain('Vegetarian');
  expect(book.getWorksheet('Example').getRow(3).values.slice(1)).toEqual(headers);
  const sample = book.getWorksheet('Example').getRow(4).values.slice(1);
  sample[headers.indexOf('Variants JSON')] = '[{"name":"Large","price":75}]';
  sample[headers.indexOf('Modifiers JSON')] = '[{"name":"Milk","price":10}]';
  sheet.addRow(sample);
  for (const legacy of [false, true]) {
    if (legacy) sheet.spliceColumns(10, 0, ['Vegetarian', 'No']);
    const bytes = Array.from(await book.xlsx.writeBuffer());
    const rows = await page.evaluate(async data => {
      const { readMenuWorkbook } = await import('/src/menuWorkbook.ts');
      return readMenuWorkbook(new File([new Uint8Array(data)], 'items.xlsx'));
    }, bytes);
    expect(rows[0]).toMatchObject({ available: true, group: 'Beverages', additionalGroups: ['Breakfast'],
      variants: [{ name: 'Large', price: 75 }], modifiers: [{ name: 'Milk', price: 10 }] });
    expect(rows[0]).not.toHaveProperty('vegetarian');
  }
});
