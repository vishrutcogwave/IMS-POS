import { test, expect } from '@playwright/test';
import path from 'node:path';

// Exercise the same offline assets packaged by Gradle. Android owns the bridge, session and sound.
async function boot(page, { closed=false, transfer=false, cancel=false }={}) {
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/waiter/**',r=>r.fulfill({path:path.resolve('waiter-apk/src/main/assets',path.basename(r.request().url()))}));
  await page.addInitScript(({closed,transfer,cancel})=>{
    const session={user:{name:'Ravi',permissions:['ORDER','QR_REQUESTS','PRINT_JOBS','REPRINT_KOT',...(transfer?['TRANSFER','TRANSFER_ITEMS']:[]),...(cancel?['CANCEL']:[])]},
      tenant:{name:'Cafe <b>Test</b>',qr_ordering_enabled:true},outlets:[{name:'Garden restaurant',id:'one',branch_id:'A'},{name:'Bar',id:'two',branch_id:'B'}]};
    const item={id:'i',name:'Cottage cheese with black pepper and vegetables',price:110,category_id:'c',available:true,variants:[{name:'Large',price:210}],modifiers:[{name:'Extra cheese',price:10}]};
    const catalog={stewards:[{id:'s',name:'Ravi',active:true}],groups:[{id:'g',name:'Starters'}],categories:[{id:'c',name:'Vegetables',group_id:'g'}],
      items:[item,{...item,id:'z',available:false,name:'Unavailable'}],tables:[{id:'t',section:'Garden terrace',name:'VIP1'},{id:'t2',section:'Main',name:'B1'}]};
    const line={id:'l',name:item.name,notes:'No cream',quantity:1,unit_price:220,sent_quantity:0};
    const order={id:'o',service_mode:'DINE_IN',version:1,order_number:'ORD-1',table_id:'t',table_name:'VIP1',status:'OPEN',items:[line],kots:[],total:220};
    let accepted=false, active=true;
    window.writes=[];
    window.Waiter={
      session:()=>true,outlet:()=>'one',monitor:id=>window.listening=id,status:()=>'Connected · Firebase registered',
      soundIssue:()=>window.soundBlock||'',settings:()=>window.settingsOpened=true,testRing:()=>window.testPlayed=true,
      request(id,method,url,raw){
        const data=JSON.parse(raw);
        if(method!=='GET')window.writes.push([url,data]);
        const route=url.split('?')[0];
        const reply=data=>setTimeout(()=>window.reply(id,200,JSON.stringify(data)),5);
        if (route==='/auth/me') return reply(session);
        if (route==='/catalog')return reply(catalog);
        if (route==='/business-day')return reply({managed:true,active:!closed});
        if (route==='/qr/requests')return reply(accepted?[]:[{id:'q',table_name:'VIP1',guest_name:'First guest',request_type:'ORDER',items:[line],created_at:Date.now()}]);
        if (route==='/qr/requests/q'){accepted=true;return reply({orderId:'o'})}
        if (route==='/orders')return reply(active?[order]:[]);
        if (route==='/waiter/tickets')return reply(order.kots);
        if (route==='/orders/o/send'){
          line.sent_quantity=1;
          order.version++;
          order.kots=[{id:'k',order_id:'o',number:'KOT-1',printing:'PENDING',created_at:Date.now(),items:[line]}];
        }
        if (route==='/orders/o/cancel'){active=false;order.status='CANCELLED'}
        if (route==='/orders/o/transfer'||route==='/orders/o/transfer-items'){order.table_id=data.tableId;order.table_name='B1'}
        return reply(order)
      }
    }
  },{closed,transfer,cancel});
  await page.goto('/waiter/index.html');
  await expect(page.getByText('First guest',{exact:false})).toBeVisible();
  return errors;
}
const click=(page,name)=>page.getByRole('button',{name,exact:true}).click();
async function checkWidth(page){
  expect(await page.evaluate(()=>['html','main','dialog[open]','footer','nav'].some(s=>{
    const el=document.querySelector(s);return el&&el.scrollWidth>el.clientWidth+1;
  }))).toBe(false);
}
test('Sound diagnostics and local ring test stay separate from order handling',async({page})=>{
  await page.setViewportSize({width:320,height:568});
  const errors=await boot(page);
  const reason='Raise the notification volume above zero.';
  await page.evaluate(text=>{window.soundBlock=text;window.resumeApp()},reason);
  await expect(page.getByRole('button',{name:'Sound off · '+reason})).toBeVisible();
  await checkWidth(page);
  await click(page,'More');
  await expect(page.getByText(/Firebase registered/)).toBeVisible();
  await expect(page.getByRole('alert')).toContainText(reason);
  await expect(page.getByRole('button',{name:'Test ring'})).toHaveCount(0);
  await click(page,'Fix sound');
  expect(await page.evaluate(()=>window.settingsOpened)).toBe(true);
  await page.evaluate(()=>{window.soundBlock='';window.resumeApp()});
  await expect(page.getByRole('alert')).toHaveCount(0);
  await click(page,'Test ring');
  expect(await page.evaluate(()=>window.testPlayed)).toBe(true);
  expect(await page.evaluate(()=>window.writes)).toEqual([]);
  await checkWidth(page);
  expect(errors).toEqual([]);
});
for (const width of [320,390,768]) {
  test('Waiter QR review, KOT, reprint and navigation at '+width,async({page})=>{
    await page.setViewportSize({width,height:width===320?568:820});
    const errors=await boot(page);
    await checkWidth(page);
    await click(page,'Accept');
    await checkWidth(page);
    await click(page,'Accept order');
    await expect(page.getByText('Not sent',{exact:true})).toBeVisible();
    await expect(page.getByText('Transfer table')).toHaveCount(0);
    await expect(page.getByText('Transfer items')).toHaveCount(0);
    await checkWidth(page);
    await click(page,'Add items');
    await click(page,'Starters');
    await click(page,'Vegetables');
    await expect(page.getByText('Unavailable')).toHaveCount(0);
    await page.getByPlaceholder('Search dishes').fill('pepper');
    await page.locator('.dish').click();
    await checkWidth(page);
    await page.getByLabel(/Large/).check();
    await page.getByLabel(/Extra cheese/).check();
    await click(page,'Add to cart');
    await page.locator('footer button').click();
    await click(page,'Send KOT · 1 item');
    await click(page,'Confirm KOT');
    await expect(page.getByText('Print · PENDING')).toBeVisible();
    await expect(page.getByText('Cancel KOT')).toHaveCount(0);
    await click(page,'Reprint');
    await page.getByLabel('Reason').fill('Printer back online');
    await click(page,'Confirm');
    await expect(page.locator('dialog')).not.toBeVisible();
    const writes=await page.evaluate(()=>window.writes);
    expect(writes.map(x=>x[0])).toEqual(['/qr/requests/q','/orders/o/items','/orders/o/send','/kots/k/reprint']);
    expect(writes[1][1]).toMatchObject({groupId:'g',categoryId:'c',variant:'Large',modifiers:['Extra cheese']});
    expect(errors).toEqual([]);
  });
}
test('Waiter closed business day and outlet switch',async({page})=>{
  const errors=await boot(page,{closed:true});
  await expect(page.getByText(/Business day closed/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Accept'})).toHaveCount(0);
  await click(page,'More');
  await click(page,'Switch outlet');
  await page.getByLabel('Listen at').selectOption('two');
  await click(page,'Switch');
  await expect.poll(()=>page.evaluate(()=>window.listening)).toBe('two');
  expect(errors).toEqual([]);
});
test('Waiter transfer and cancellation require reasons',async({page})=>{
  const errors=await boot(page,{transfer:true,cancel:true});
  await click(page,'Tables');
  await page.locator('[data-a=table]').first().click();
  await click(page,'Transfer table');
  await page.getByLabel('Move to').selectOption('t2');
  await page.getByLabel('Reason').fill('Guests moved');
  await click(page,'Confirm');
  await expect(page.locator('h1')).toContainText('B1');
  await click(page,'Cancel order');
  await page.getByLabel('Reason').fill('Guests left');
  await click(page,'Confirm');
  await expect(page.locator('h1')).toHaveText('Tables');
  expect(await page.evaluate(()=>window.writes.map(x=>x[0]))).toEqual(['/orders/o/transfer','/orders/o/cancel']);
  expect(errors).toEqual([]);
});

for(const width of [320,768]) test('Waiter item transfer at '+width,async({page})=>{
  await page.setViewportSize({width,height:690});
  const errors=await boot(page,{transfer:true});
  await click(page,'Tables');
  await page.locator('[data-a=table]').first().click();
  await click(page,'Transfer items');
  await page.getByLabel('Destination table').selectOption('t2');
  await click(page,'Increase quantity');
  await page.getByLabel('Find items').fill('missing');
  await expect(page.locator('#moveCount')).toHaveText('1 selected');
  await page.getByLabel('Reason').fill('Moving to bar');
  await click(page,'Transfer selected items');
  await expect(page.locator('h1')).toContainText('B1');
  expect(await page.evaluate(()=>window.writes)).toEqual([['/orders/o/transfer-items',{version:1,tableId:'t2',items:[{itemId:'l',quantity:1}],reason:'Moving to bar',printSlip:false}]]);
  expect(errors).toEqual([]);
});
