import { test, expect } from '@playwright/test';

test('administrator previews open days and resets only the selected dates',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const property={id:'qa',slug:'demo',name:'QA branch',access_status:'ACTIVE',plan:'Test'};
  const counts={from:'2026-12-19',to:'2026-12-20',businessDays:2,openBusinessDays:1,businessDayEvents:3};
  let submitted;
  await page.addInitScript(()=>sessionStorage.setItem('pos_platform_token','local-ui-fixture'));
  await page.route('**/api/platform/**',route=>{
    const request=route.request();
    const {pathname,searchParams}=new URL(request.url());
    if(pathname.endsWith('/tenants'))return route.fulfill({json:[property]});
    if(pathname.endsWith('/profile'))return route.fulfill({json:property});
    if(pathname.endsWith('/reset-preview'))return route.fulfill({json:{...counts,...Object.fromEntries(searchParams)}});
    if(pathname.endsWith('/transactions/reset')){
      submitted=request.postDataJSON();
      return route.fulfill({json:{...counts,reset:true}});
    }
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Details',exact:true}).click({timeout:8000});
  const section=page.locator('section').filter({hasText:'Reset transactions for selected dates'}).last();
  await section.getByLabel('Business date from').fill(counts.from);
  await section.getByLabel('Business date to').fill(counts.to);
  await section.getByRole('button',{name:'Preview records'}).click();
  await expect(section.getByText(/2 business days .*1 unclosed/)).toBeVisible();
  await expect(section.getByText(/includes open business days/)).toBeVisible();
  const submit=section.getByRole('button',{name:'Delete transactions and day history'});
  await expect(submit).toBeDisabled();
  await section.getByLabel('Reason').fill('Local test');
  await section.getByLabel(/Confirm Property ID/).fill(property.slug);
  await submit.click();
  await expect(section.getByText(/Selected open days were removed/)).toBeVisible();
  expect(submitted).toEqual({from:counts.from,to:counts.to,reason:'Local test',confirmSlug:property.slug});
});
