import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';

const tables = [
  { tableId: 'table-1', name: 'VIP1', section: 'VIP', url: 'https://pos.example.test/q/' + 'A'.repeat(43) },
  { tableId: 'table-2', name: 'VIP2', section: 'VIP', url: 'https://pos.example.test/q/' + 'B'.repeat(43) },
];

for (const width of [390, 1280]) {
  test(`download stable table QR PDF at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 850 });
    const writes = [];
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (route.request().method() === 'POST') writes.push(path);
      if (path === '/api/catalog') return route.fulfill({ json: { tables: tables.map(t => ({ id: t.tableId, name: t.name, section: t.section })) } });
      if (path === '/api/qr/codes/fixed') return route.fulfill({ json: { tables, disabled: [] } });
      if (path === '/api/qr/codes/code-1/link') return route.fulfill({ json: { url: tables[0].url } });
      if (path === '/api/qr/codes') return route.fulfill({ json: [{ id: 'code-1', table_id: 'table-1', table_name: 'VIP1', table_section: 'VIP', link_active: true, can_reprint: true }] });
      return route.fulfill({ json: [] });
    });
    await page.goto('/test-fixtures/table-qr.html');
    await page.getByText('Table QR links · manage and print').click();
    const button = page.getByRole('button', { name: 'Download All Table QRs (PDF)' });
    await expect(button).toBeVisible();
    const pdfs = [];
    for (let i = 0; i < 2; i++) {
      const downloading = page.waitForEvent('download');
      await button.click();
      const download = await downloading;
      const file = testInfo.outputPath(`tables-${i}.pdf`);
      await download.saveAs(file);
      pdfs.push(await fs.readFile(file));
      await expect(page.getByRole('status')).toContainText('Downloaded 2 table QR pages');
    }
    expect(pdfs[0].equals(pdfs[1])).toBe(true);
    expect(pdfs[0].subarray(0, 8).toString()).toBe('%PDF-1.4');
    expect(pdfs[0].toString('latin1')).toContain('/Count 2');
    const pdfText = pdfs[0].toString('latin1');
    const xref = Number(pdfText.match(/startxref\n(\d+)/)[1]);
    expect(pdfText.slice(xref, xref + 4)).toBe('xref');
    expect(writes).toEqual(['/api/qr/codes/fixed', '/api/qr/codes/fixed']);
    await page.getByRole('button', { name: 'View / print' }).click();
    await expect(page.getByRole('button', { name: 'Print QR' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('QR download is unavailable without settings permission', async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ json: new URL(route.request().url()).pathname === '/api/catalog' ? { tables: [] } : [] }));
  await page.goto('/test-fixtures/table-qr.html?readOnly');
  await expect(page.getByText('Table QR links · manage and print')).toHaveCount(0);
});

test('disabled table QR can be enabled and disabled from its row', async ({ page }) => {
  let active = false;
  const writes = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    if (path === '/api/catalog') return route.fulfill({ json: { tables: [{ id: 'table-1', name: 'VIP1', section: 'VIP' }] } });
    if (path === '/api/qr/codes') return route.fulfill({ json: [{ id: 'code-1', table_id: 'table-1', table_name: 'VIP1', table_section: 'VIP', link_active: active, can_reprint: active }] });
    if (path === '/api/qr/codes/code-1/enable' && method === 'POST') {
      writes.push('enable'); active = true; return route.fulfill({ json: { ok: true } });
    }
    if (path === '/api/qr/codes/code-1' && method === 'DELETE') {
      writes.push('disable'); active = false; return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: [] });
  });
  await page.goto('/test-fixtures/table-qr.html');
  await page.getByText('Table QR links · manage and print').click();
  await page.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(page.getByRole('button', { name: 'View / print' })).toBeVisible();
  await page.getByRole('button', { name: 'Disable', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Enable', exact: true })).toBeVisible();
  expect(writes).toEqual(['enable', 'disable']);
});

test('replacing a fixed QR requires explicit confirmation', async ({ page }) => {
  const writes = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === 'POST') writes.push(path);
    return route.fulfill({ json: path === '/api/catalog' ? { tables: [{ id: 'table-1', name: 'VIP1', section: 'VIP' }] } : [] });
  });
  await page.goto('/test-fixtures/table-qr.html');
  await page.getByText('Table QR links · manage and print').click();
  await page.getByText('Advanced QR replacement').click();
  await page.getByLabel('Outlet · table').selectOption('outlet-1|table-1');
  page.once('dialog', dialog => void dialog.dismiss());
  await page.getByRole('button', { name: 'Replace QR link' }).click();
  expect(writes).toEqual([]);
});
