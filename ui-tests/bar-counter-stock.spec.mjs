import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
const { Workbook }=createRequire(new URL('../frontend/package.json',import.meta.url))('exceljs');

for (const width of [390, 1280]) test('counter stock workbook review at '+width+'px', async ({page})=>{
  await page.setViewportSize({width,height:850});
  const item={itemId:'11111111-1111-4111-8111-111111111111',name:'Royal Stag',bottleMl:750,
    fullBottles:5,looseMl:200,totalMl:3950,active:true,revision:'a'.repeat(32)};
  let submitted;
  await page.route('**/api/inventory/bar**',async route=>{
    const req=route.request(), path=new URL(req.url()).pathname;
    if(path.endsWith('/counter-stock/preview')) return route.fulfill({json:{changes:[{
      itemId:item.itemId,name:item.name,beforeMl:3950,afterMl:4700,differenceMl:750}]}});
    if(path.endsWith('/counter-stock')) {
      if(req.method()==='POST'){submitted=req.postDataJSON();return route.fulfill({json:{saved:1}});}
      return route.fulfill({json:{branchId:'test-branch',date:'2026-12-19',items:[item]}});
    }
    return route.fulfill({json:{items:[],entries:[],counterAdjustments:[]}});
  });
  await page.goto('/test-fixtures/bar-undo.html?stockImport');
  const downloadPromise=page.waitForEvent('download');
  await page.getByRole('button',{name:'Download stock Excel'}).click();
  const download=await downloadPromise;
  const book=new Workbook(); await book.xlsx.readFile(await download.path());
  const sheet=book.getWorksheet('Bar Counter');
  expect(sheet.getCell('D2').value).toBe(5);
  sheet.getCell('D2').value=6;
  const buffer=await book.xlsx.writeBuffer();
  await page.locator('input[type=file][accept=".xlsx"]').setInputFiles({name:'edited.xlsx',
    mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(buffer)});
  await expect(page.getByRole('heading',{name:/Review stock adjustments/})).toBeVisible();
  await expect(page.getByText('4700',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Confirm stock update'})).toBeDisabled();
  await page.getByLabel('Adjustment reason').fill('Counted at counter');
  await page.getByRole('button',{name:'Confirm stock update'}).click();
  await expect(page.getByText('Bar Counter stock updated.')).toBeVisible();
  expect(submitted).toMatchObject({branchId:'test-branch',date:'2026-12-19',reason:'Counted at counter',
    lines:[{itemId:item.itemId,revision:item.revision,fullBottles:6,looseMl:200}]});
});
