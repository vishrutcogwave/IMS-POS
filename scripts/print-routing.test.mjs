import { createRequire } from 'node:module';
const { build } = createRequire(new URL('../frontend/package.json', import.meta.url))('esbuild');
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const code = (
  await build({
    stdin: {
      resolveDir: process.cwd() + '/frontend',
      loader: 'tsx',
      contents: `

import {createRoot} from 'react-dom/client'
import {PcPrintSetup} from './src/PcPrintSetup'
import {storageKey,pcPrinting,dispatchPcPrint} from './src/pcPrinting'
window.prints=[];window.syncs=0
const status={ok:true,platform:"WINDOWS",namedPrinters:true,printers:["Bill","Default","Kitchen"],defaultPrinter:"Default"}
const config={key:"test",pcId:"a".repeat(32),printers:[{name:"Bill",ip:""}],categories:{},bills:[]}
if(!pcPrinting())localStorage.setItem(storageKey,JSON.stringify(config))
window.fetch=async(url,o)=>{
let response=status
if(url.endsWith('/background')){
if(o.body){
  if(window.offline) throw Error("bridge offline")
  const input=JSON.parse(o.body)
  if(input.expectedRevision!=='revision') throw Error('Missing revision')
  window.syncs++
  if(!window.ignoreWrite) localStorage.setItem('agent',JSON.stringify(input.routes.categories))
}
response={paired:!window.unpaired,pcId:'worker',branchId:window.branch||'one',revision:'revision',routes:{printers:config.printers,bills:[],categories:JSON.parse(localStorage.getItem('agent')||'{}')}}
}else if(url.endsWith('/print')){prints.push(JSON.parse(o.body).printerName);response={success:true}}
else if(!url.endsWith('/status')) throw Error(url)
return Response.json(response)
}
window.run=async(type,ids,mapping={})=>{
window.prints=[]
const c=pcPrinting();Object.assign(c.categories,mapping)
const r=await dispatchPcPrint(c,{id:"test",document_type:type,copies:1,payload:{title:"KOT",lines:ids.map(i=>({categoryId:i,name:"Dish"+i,quantity:1}))}})
return [r.status,prints]
}
window.counts=()=>[Object.keys(pcPrinting().categories).length,Object.keys(JSON.parse(localStorage.getItem("agent")||"{}")).length,syncs]
createRoot(document.body).render(<PcPrintSetup categories={Array.from({length:39},(_,i)=>({id:"c"+i,name:"Category "+i}))} branchId="one" canPair/>)
`,
    },
    bundle: true,
    jsx: 'automatic',
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  })
).outputFiles[0].text;
const b = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const p = await b.newPage();
  p.setDefaultTimeout(3000);
  p.on('pageerror', (e) => console.log(e.message));
  await p.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '<body></body>' }));
  async function open(settings = {}) {
    await p.goto('http://localhost:5173/');
    await p.evaluate((s) => Object.assign(window, s) && true, settings);
    await p.addScriptTag({ content: code });
  }
  async function assign(n) {
    for (let i = 0; i < n; i++) {
      if (i) await p.getByText('Next', { exact: true }).click();
      await p.getByLabel('Select all categories on this page').check();
    }
    await p.locator('select').selectOption('Bill');
    await p.getByText('Apply to selected').click();
    await p.getByText('Category printer assignments saved.').waitFor();
    return p.evaluate(() => counts());
  }
  await open();
  await p.getByText('Background printing is configured on this PC.').waitFor();
  assert.deepEqual(await assign(1), [10, 10, 1]);
  await open();
  assert.deepEqual(await assign(4), [39, 39, 1]);
  for (const [type, ids, mapping, expected] of [
    ['KOT', Array.from({ length: 39 }, (_, i) => 'c' + i), {}, ['PRINTED', ['Bill']]],
    ['KOT_CANCEL', ['c1', 'c2'], {}, ['PRINTED', ['Bill']]],
    ['KOT', ['c1', 'c2'], { c2: 'Kitchen' }, ['PRINTED', ['Bill', 'Kitchen']]],
    ['KOT', ['c1', 'unknown'], {}, ['PRINTED', ['Bill', 'Default']]],
    ['KOT', [''], {}, ['FAILED', []]],
    ['KOT', ['c1'], { c1: 'Offline' }, ['FAILED', []]],
  ]) {
    const result = await p.evaluate((a) => run(...a), [type, ids, mapping]);
    console.log(type, ids.length, result);
    assert.deepEqual(result, expected);
  }
  // Simulate an older browser that saved 39 mappings with only 10 reaching the worker.
  await p.evaluate(() => {
    const key = 'hearth-pc-printing',
      saved = JSON.parse(localStorage.getItem(key));
    delete saved.agentId;
    delete saved.backgroundPaired;
    localStorage.setItem(key, JSON.stringify(saved));
    const routes = Object.fromEntries(Object.entries(saved.categories).slice(0, 10));
    routes.otherOutlet = 'Kitchen';
    localStorage.setItem('agent', JSON.stringify(routes));
  });
  await open();
  await p.getByText('Background printing is configured on this PC.').waitFor();
  assert.deepEqual(await p.evaluate(() => counts()), [40, 40, 1]);
  assert.equal(await p.evaluate(() => JSON.parse(localStorage.agent).otherOutlet), 'Kitchen');
  await open();
  await p.getByText('Background printing is configured on this PC.').waitFor();
  assert.deepEqual(await p.evaluate(() => counts()), [40, 40, 0]);
  await p.evaluate(() => {
    window.offline = true;
  });
  await p.getByRole('button', { name: 'Remove printer assignment for Category 0', exact: true }).click();
  await p.getByText(/Printer settings unverified/).waitFor();
  assert.deepEqual(await p.evaluate(() => counts()), [40, 40, 0]);
  console.log('Reopen, legacy repair, cross-outlet preservation and failed saves passed');
  await open({ branch: 'other' });
  await p.getByText(/Printer settings unverified/).waitFor();
  assert.deepEqual(await p.evaluate(() => counts()), [40, 40, 0]);
  await open({ ignoreWrite: true });
  await p.getByRole('button', { name: 'Remove printer assignment for Category 0', exact: true }).click();
  await p.getByText(/Printer settings unverified/).waitFor();
  assert.deepEqual(await p.evaluate(() => counts()), [40, 40, 1]);
  await open({ unpaired: true });
  await p.getByText(/Printer settings unverified/).waitFor();
  assert.deepEqual(await p.evaluate(() => counts()), [40, 40, 0]);
  await p.evaluate(() => localStorage.clear());
  await open({ unpaired: true });
  assert.deepEqual(await assign(1), [10, 0, 0]);
  console.log('Branch mismatch, unconfirmed writes, lost pairing and local-only mode passed');
} finally {
  await b.close();
}
