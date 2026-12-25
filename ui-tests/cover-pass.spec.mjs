import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

test('Cover disabled and enabled settlement with an actual local bill', async ({ page }) => {
  const { request } = page;
  if (fs.existsSync('.env')) process.loadEnvFile('.env');
  const auth=await request.post('/api/platform/login',{data:{
    email:process.env.APP_PLATFORM_ADMIN_EMAIL,password:process.env.APP_PLATFORM_ADMIN_PASSWORD
  }});
  expect(auth.ok()).toBeTruthy();
  const {token}=await auth.json();
  const admin=await page.context().newPage();
  await admin.addInitScript(value=>sessionStorage.setItem('pos_platform_token',value),token);
  await admin.goto('/');
  await admin.getByRole('button',{name:'Add restaurant'}).click();
  const slug='cover-ui-'+randomUUID().slice(0,8),password=randomUUID(),email='owner@example.test';
  const fields={businessName:slug,slug,name:'Cover Owner',email,password,maxBranches:'1',maxUsers:'2'};
  for(const [field,value] of Object.entries(fields))await admin.locator('input[name="'+field+'"]').fill(value);
  const box=admin.getByLabel('Enable Cover Charges');
  await expect(box).not.toBeChecked();
  await box.check();
  await admin.getByRole('button',{name:'Create restaurant'}).click();
  await expect(admin.getByText('Restaurant created.')).toBeVisible();
  await admin.getByLabel('Search restaurants').fill(slug);
  await admin.getByRole('button',{name:'Subscription',exact:true}).click();
  await expect(box).toBeChecked();
  await expect(admin.getByText(/Cover charges enabled at creation/)).toBeVisible();
  const login=await request.post('/api/auth/login',{data:{tenantSlug:slug,email,password}});
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  const outletId = session.outlets[0].id;
  const t = session.tenant;
  async function write(url, data, method='POST') {
    const response = await request.fetch('/api'+url,{method,data,headers:{
      'X-CSRF-Token':session.csrfToken,'Idempotency-Key':randomUUID()
    }});
    expect(response.ok(),await response.text()).toBeTruthy();
    return response.json();
  }
  expect(t.cover_charges_enabled).toBe(true);
  async function toggle(enabled) {
    await box.setChecked(enabled);
    await admin.getByLabel('Reason for change').fill('Local cover QA '+enabled);
    const saved=admin.waitForResponse(r=>r.request().method()==='PUT'&&r.url().endsWith('/tenants/'+t.id));
    await admin.getByRole('button',{name:'Save subscription'}).click();
    expect((await (await saved).json()).cover_charges_enabled).toBe(enabled);
    await expect(admin.getByLabel('Reason for change')).toHaveValue('');
    await expect(box).toBeChecked({checked:enabled});
  }
  await write('/settings/printers',{outletId,name:'Demo Receipt',deviceKey:'test-receipt',documentType:'BILL',paperWidth:80,copies:1,enabled:true,isFallback:false,isReceipt:true,template:'STANDARD'});
  const bill = await write('/open-bills',{outletId,items:[{name:'Cover UI',rate:100,quantity:1}]});
  async function open(){
    await page.goto('/');
    await page.getByRole('button',{name:'Bills',exact:true}).click();
    await page.getByRole('button',{name:'#'+bill.bill_number,exact:true}).click();
    await page.getByRole('button',{name:'Settle bill',exact:true}).click();
  }
  try {
    await toggle(false);
    await page.goto('/');
    await page.getByRole('button',{name:'Reports',exact:true}).click();
    await expect(page.getByRole('tab',{name:'Daily Sales'})).toBeVisible();
    await expect(page.getByRole('tab',{name:'Cover Charges'})).toHaveCount(0);
    await open();
    const code=page.getByPlaceholder('e.g. CP-123456');
    await expect(code).toHaveCount(0);
    await toggle(true);
    const pass=await write('/cover-passes',{outletId,customerName:'Test Guest',mobile:'9999999999',amount:100,paymentMethod:'CASH'});
    await open();
    await code.fill(pass.pass_code);
    await expect(page.getByRole('button',{name:/Record .* payment/})).toBeDisabled();
    await page.getByRole('button',{name:'Verify',exact:true}).click();
    await expect(page.getByText(/Fully covered/)).toBeVisible();
    const amount=page.getByLabel(/Amount to redeem/);
    await amount.fill('101');
    await expect(page.getByRole('button',{name:/Record .* payment/})).toBeDisabled();
    await amount.fill('20');
    await expect(page.getByRole('button',{name:/Record .*80.00 payment/})).toBeEnabled();
    await code.fill(pass.pass_code);
    await page.getByRole('button',{name:'Verify',exact:true}).click();
    await expect(page.getByText('This pass is already on the bill.')).toBeVisible();
    await page.getByRole('button',{name:'Clear',exact:true}).click();
    const second=await write('/cover-passes',{outletId,customerName:'Camera Guest',mobile:'9999999998',amount:80,paymentMethod:'CASH'});
    await page.evaluate(async value=>{
      const { qrMatrix }=await import('/src/qrCode.ts');
      const rows=qrMatrix(value);
      const c=document.createElement('canvas');
      c.width=c.height=(rows.length+8)*12;
      const ctx=c.getContext('2d');
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{
        const stream=c.captureStream(10);
        window.coverStream=stream;
        ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle='black';
        rows.forEach((line,y)=>line.forEach((dark,x)=>{if(dark)ctx.fillRect((x+4)*12,(y+4)*12,12,12)}));
        return stream;
      }});
    },second.pass_code);
    await page.getByRole('button',{name:'Scan QR'}).click();
    await expect(page.getByText('Camera Guest',{exact:true})).toBeVisible();
    expect(await page.evaluate(()=>window.coverStream.getTracks()[0].readyState)).toBe('ended');
    await page.getByRole('button',{name:'Remove pass for Camera Guest'}).click();
    await code.fill(second.pass_code);
    await page.getByRole('button',{name:'Verify',exact:true}).click();
    await expect(page.getByText(/Fully covered/)).toBeVisible();
    const result=page.waitForResponse(r=>r.url().endsWith('/settle'));
    await page.getByRole('button',{name:'Complete bill'}).click();
    const paid=await (await result).json();
    expect(paid.status).toBe('PAID');
    expect(Number(paid.balance_due)).toBe(0);
    await page.goto('/');
    await page.getByRole('button',{name:'Reports',exact:true}).click();
    await page.getByRole('tab',{name:'Cover Charges'}).click();
    await expect(page.getByRole('row').filter({hasText:'Test Guest'})).toContainText('Cover Owner');
    await toggle(false);
    expect((await request.get('/api/reports/cover-charges?outletId='+outletId)).status()).toBe(403);
    await toggle(true);
    expect((await (await request.get('/api/cover-passes?outletId='+outletId)).json())[0].remaining_amount).toBe(0);
  } finally {
    const latest=await (await request.get('/api/bills/'+bill.id)).json();
    await admin.close();
    if(latest.status==='OPEN') await write('/bills/'+bill.id+'/cancel',{version:latest.version,reason:'Local cover cleanup'});
    if(latest.status==='PAID') await write('/bills/'+bill.id+'/reverse',{version:latest.version,reason:'Local cover cleanup',refundReference:'QA',reopen:false});
    const headers={Authorization:'Bearer '+token};
    const cleanup=await request.delete('/api/platform/tenants/'+t.id,{headers,data:{confirmSlug:slug}});
    expect(cleanup.ok(),await cleanup.text()).toBeTruthy();
    await request.post('/api/platform/logout',{headers,data:{}});
  }
});

test('Cover mobile assets handle disabled accounts, confirmation, history and sign out',async({page})=>{
  await page.setViewportSize({width:320,height:640});
  await page.route('**/cover/**',r=>r.fulfill({path:path.resolve('cover-apk/src/main/assets',path.basename(r.request().url()))}));
  await page.addInitScript(()=>{
    let enabled=false;
    const passes=[];
    window.Cover={session:()=>false,outlet:()=>'',select(){},logout(){},request(id,method,url,raw){
      let data={};
      if(url==='/auth/login'){
        data={tenant:{cover_charges_enabled:enabled,name:'Cafe'},user:{permissions:['BILL'],name:'Sam'},outlets:[{name:'Main',id:'one',payment_methods:['CASH']}]};
        enabled=true;
      } else if(url==='/cover-passes'){
        data={customer_name:JSON.parse(raw).customerName,pass_code:'CP-TEST',initial_amount:100,remaining_amount:100,status:'ACTIVE',payment_method:'CASH',created_at:new Date()};
        passes.push(data);
      } else if(url.startsWith('/cover-passes?'))data=passes;
      window.reply(id,200,JSON.stringify(data));
    }};
  });
  await page.goto('/cover/index.html');
  for(let i=0;i<2;i++){
    await page.getByLabel('Property ID').fill('demo');
    await page.getByLabel('Staff email').fill('test@example.test');
    await page.getByLabel('Password').fill('demo');
    await page.getByText('Sign in').click();
    if(!i)await expect(page.getByText(/disabled/)).toBeVisible();
  }
  await page.getByLabel('Guest name').fill('<b>Test</b>');
  await page.getByLabel('Mobile').fill('9999999999');
  await page.getByLabel(/Amount/).fill('100');
  await page.getByText('Review payment').click();
  await page.getByText('Issue pass',{exact:true}).click();
  await expect(page.getByText('CP-TEST')).toBeVisible();
  await page.getByText('History',{exact:true}).click();
  await expect(page.getByText('<b>Test</b>')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  await page.getByText('More',{exact:true}).click();
  await page.getByText('Sign out').click();
  await expect(page.getByText('Sign in')).toBeVisible();
});
