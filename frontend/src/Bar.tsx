import { useState } from 'react';
import { api } from './api';
import { Button, Empty, Field, Loading, LoadError, PaginatedRows, Refresh, useAction, useLoad, useWorkspace } from './ui';
import { downloadReportExcel } from './reportExcel';
import { matchesReport } from './reportSearch';
import './inventory.css';
import { CounterStockImport } from './CounterStockImport';

type Item = {
  id:string; name:string; active:boolean; bottle_ml:number; minimum_bottles:number;
  store_open:number; store_close:number; adjustments:number; purchased:number; supplier_returns:number;
  loose_ml:number|null; opening_ml:number; issued:number; returned:number; consumed_ml:number; waste_ml:number; counter_adjustment_ml:number; day_end_confirmed?:boolean;
};
type Entry = {
  id:string; item_id:string; business_date:string; document_no:string; kind:'ISSUE'|'RETURN'|'CLOSE';
  name:string; staff:string; bottles:number; bottle_ml:number; consumed_ml:number; counted_ml:number|null;
  waste_ml:number; draft:boolean; version:number; received_by:string|null; reason:string; updated_at:string;
};
export type Snapshot = {items:Item[]; entries:Entry[]; counterAdjustments?:{id:string;item_id:string;name:string;business_date:string;before_ml:number;after_ml:number;reason:string;staff:string}[]};
export type Area = 'Kitchen'|'Main Bar'|'Bar Counter';

export function Areas({area,change}:{area:Area;change:(value:Area)=>void}) {
  const {can}=useWorkspace();
  const areas:Area[]=[];
  if(can('INVENTORY')) areas.push('Kitchen');
  if(can('BAR_VIEW')) areas.push('Main Bar');
  if(can('BAR_COUNTER')) areas.push('Bar Counter');
  return <div className="inventory-tabs bar-areas" role="group" aria-label="Inventory area">
    {areas.map(value=><button key={value} type="button" className={area===value?'active':''} aria-pressed={area===value} onClick={()=>change(value)}>{value}</button>)}
  </div>;
}

const available=(item:Item)=>Number(item.opening_ml)+(item.issued-item.returned)*item.bottle_ml+Number(item.counter_adjustment_ml||0);
const closing=(item:Item)=>available(item)-item.consumed_ml-item.waste_ml;
const looseStock=(i:Item)=>i.loose_ml!=null&&i.loose_ml<=closing(i)&&(closing(i)-i.loose_ml)%i.bottle_ml===0?i.loose_ml:closing(i)%i.bottle_ml;
const unopened=(i:Item)=>(closing(i)-looseStock(i))/i.bottle_ml;
type Inputs={ bottles?:string; consumedBottles?:string; consumedMl?:string; waste?:string };
type Mode='Issue bottles'|'Return bottles'|'Day-end'|'Correct day-end'|'Undo day-end';

export function BarCounter({branch,businessDay,issuing=false,onTransfer}:{branch:string;businessDay?:string;issuing?:boolean;onTransfer?:()=>void}) {
  const {can}=useWorkspace();
  const now=businessDay;
  const [chosen,setDate]=useState<string>();
  const date=chosen??now;
  const [mode,setMode]=useState<Mode>();
  const [revision,setRevision]=useState(0);
  if(!now) return <Loading text="Loading inventory date..."/>;
  const modes:Mode[]=[];
  if(!issuing){
  if(can('BAR_RETURN')) modes.push('Return bottles');
  if(can('BAR_CONSUME')||can('BAR_CONFIRM')) modes.push('Day-end');
  if(can('BAR_EDIT')) modes.push('Correct day-end','Undo day-end');
  }
  return <>
    <section className="card inventory-form">
      <div className="section-heading"><div><h2>{issuing?'Main Bar transfers':'Bar Counter'}</h2><p>{issuing?'Issues move whole bottles to Bar Counter immediately. Select an earlier date to view transfer history.':'Acknowledge deliveries, return unopened bottles and record day-end consumption in ml.'}</p></div>
        <Refresh busy={false} onClick={()=>setRevision(n=>n+1)}/></div>
      <div className="inventory-actions">
        <Field label="Business date"><input type="date" max={now} value={date} onChange={e=>{setDate(e.target.value);setMode(undefined);}}/></Field>
        {modes.map(m=><Button key={m} className={mode===m?'':'subtle'} disabled={m.endsWith('bottles')&&date!==now} onClick={()=>{setDate(date);setMode(m===mode?undefined:m);}}>{m}</Button>)}
      </div>
    </section>
    {date!==now&&<Button className="subtle" onClick={()=>{setDate(undefined);setMode(undefined);}}>Use current inventory date ({now})</Button>}
    {!issuing&&can('BAR_STOCK_IMPORT')&&<CounterStockImport key={branch} branch={branch} onSaved={()=>setRevision(n=>n+1)}/>}
    {date&&branch&&<CounterSheet key={branch+date+mode+revision} branch={branch} date={date} issuing={issuing} onTransfer={onTransfer} mode={issuing?(can('BAR_ISSUE')&&date===now?'Issue bottles':undefined):(returnMode(mode,date===now))}/>}
  </>;
}

function returnMode(mode:Mode|undefined,current:boolean){return !current&&mode==='Return bottles'?undefined:mode;}

function CounterSheet({branch,date,mode,issuing,onTransfer}:{branch:string;date:string;mode?:Mode;issuing:boolean;onTransfer?:()=>void}) {
  const {can}=useWorkspace();
  const {data,loading,error,reload}=useLoad(()=>api.barStock(branch,date,date),[branch,date]);
  const action=useAction();
  const [fields,setFields]=useState<Record<string,Inputs>>({});
  const [reason,setReason]=useState('');
  const [search,setSearch]=useState('');
  const [confirmUndo,setConfirmUndo]=useState(false);
  const issue=mode==='Issue bottles', returning=mode==='Return bottles', edit=mode==='Correct day-end', undo=mode==='Undo day-end';
  const transfer=issue||returning;
  async function post(kind:string,lines:unknown[]) {
    const result=await action.run(()=>api.postBar({branchId:branch,date,reason,kind,lines}),'Saved bar entries.');
    if(result){setFields({});setReason('');setConfirmUndo(false);reload();onTransfer?.();}
  }
  if(error) return <LoadError error={error} retry={reload}/>;
  if(!data||loading) return <Loading text="Updating counter balances…"/>;
  const rows=data.items.map(i=>{
    const previous=data.entries.find(e=>e.item_id===i.id&&e.kind==='CLOSE');
    const f=fields[i.id];
    const waste=f?.waste??String(previous?.waste_ml||0);
    const consumedBottles=f?.consumedBottles??(previous?String(Math.floor(previous.consumed_ml/i.bottle_ml)):f?'0':'');
    const consumedMl=f?.consumedMl??(previous?String(previous.consumed_ml%i.bottle_ml):f?'0':'');
    const bottles=f?.bottles??'';
    const used=Number(consumedBottles)*i.bottle_ml+Number(consumedMl);
    const left=available(i)-used-Number(waste);
    const confirmed=i.day_end_confirmed??(!!previous&&!previous.draft);
    const allowed=transfer?!confirmed&&(!previous||previous.draft)&&(i.active||returning):(edit||undo)?previous&&!previous.draft:!previous||previous.draft;
    const selected=!!f&&!!allowed&&(!transfer||bottles!=='');
    const invalid=selected&&(undo?false:transfer?Number(bottles)<1||Number(bottles)>(issue?i.store_close:unopened(i)):
      (!consumedBottles&&!consumedMl&&Number(waste)===0)||Number(consumedMl)>=i.bottle_ml||left<0||used<0)
      ||selected&&Object.values(f).some(v=>!Number.isSafeInteger(Number(v))||Number(v)<0);
    const line=undo?{itemId:i.id,expectedMl:available(i),version:previous?.version||0}:transfer?{itemId:i.id,bottles:Number(bottles)}:{itemId:i.id,expectedMl:available(i),version:previous?.version||0,wasteMl:Number(waste),consumedMl:used};
    const input=(key:keyof Inputs,label:string,value:string)=><Field label={label}><input type="number" min={0} step={1} inputMode="numeric" value={value}
      disabled={action.busy} onChange={e=>setFields({...fields,[i.id]:{...f,[key]:e.target.value}})}/></Field>;
    return {i,selected,invalid,line,content:<article key={i.id} className="bar-line">
      <div><strong>{i.name} · {i.bottle_ml} ml</strong><p>{issuing?'Store '+i.store_close+' bottles':'Counter '+closing(i)+' ml ('+unopened(i)+' full + '+looseStock(i)+' ml'+')'}</p>
        {issuing&&confirmed&&<p>Day-end confirmed — issuing locked. Use Bar Counter → Undo day-end if entered by mistake.</p>}
        {!issuing&&previous&&<p>{previous.draft?'Draft':'Confirmed'} · {previous.consumed_ml} ml consumed · {previous.waste_ml} ml waste · {previous.staff} {previous.reason}</p>}</div>
      {mode&&allowed&&<div className="bar-fields">
        {!transfer&&<label><input type="checkbox" checked={selected} onChange={e=>{const next={...fields};if(e.target.checked)next[i.id]={};else delete next[i.id];setFields(next);}}/> Include</label>}
        {undo?null:transfer?input('bottles',issue?'Issue bottles':'Unopened bottles',bottles):<>
          {input('consumedBottles','Bottles consumed',consumedBottles)}
          {input('consumedMl','Additional ml consumed',consumedMl)}
          {can('BAR_WASTE')&&input('waste','Waste ml',waste)}
          {selected&&!invalid&&<span>{used} ml consumed · {left} ml remaining</span>}
        </>}
        {selected&&<button type="button" onClick={()=>{const next={...fields};delete next[i.id];setFields(next);}}>Clear</button>}
        {invalid&&<strong role="alert">{!transfer&&Number(consumedMl)>=i.bottle_ml?'Additional ml must be less than one bottle.':'Check quantities and available stock'}</strong>}
      </div>}
    </article>};
  });
  const picked=rows.filter(r=>r.selected);
  const needsReason=edit||(!transfer&&!undo&&picked.some(r=>Number(r.line.wasteMl)>0));
  const disabled=!picked.length||picked.some(r=>r.invalid)||action.busy||(needsReason&&!reason.trim());
  const submit=(kind:string)=>void post(kind,picked.map(r=>r.line));
  return <section className="card inventory-form">
    <div className="section-heading"><h2>{mode||'Counter stock'}</h2>
      <Field label="Find bottle"><input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></Field>
    </div>
    {(mode==='Day-end'||edit)&&<p>Enter whole bottles consumed and any additional ml. Remaining stock is calculated automatically.</p>}
    {rows.length?rows.filter(r=>matchesReport(search,r.i.name)).map(r=>r.content):<Empty title="No bottles" text="Add bottles under Main Bar first."/>}
    {undo&&<p>Reopen a confirmed day-end to restore its consumption and waste to counter stock. The original count remains in the audit history.</p>}
    {mode&&<><Field label={undo?'Reason for undo':edit?'Correction reason':'Remarks · required for waste'}><input maxLength={500} value={reason} onChange={e=>{setReason(e.target.value);setConfirmUndo(false);}}/></Field>
      <div className="inventory-actions"><strong>{picked.length} selected across all results</strong>
        {transfer?<Button disabled={disabled} onClick={()=>submit(issue?'ISSUE':'RETURN')}>{issue?'Post issue':'Return unopened bottles'}</Button>:
        undo?<Button disabled={disabled||!reason.trim()} onClick={()=>setConfirmUndo(true)}>Undo day-end</Button>:
        edit?<Button disabled={disabled} onClick={()=>submit('EDIT')}>Save correction</Button>:<>
          {can('BAR_CONSUME')&&<Button className="subtle" disabled={disabled} onClick={()=>submit('DRAFT')}>Save draft</Button>}
          {can('BAR_CONFIRM')&&<Button disabled={disabled} onClick={()=>submit('CONFIRM')}>Confirm day-end</Button>}
        </>}
      </div>{undo&&confirmUndo&&<div className="inventory-actions" role="alert"><strong>Reopen the selected day-end entries?</strong>
        <Button className="subtle" onClick={()=>setConfirmUndo(false)}>Back</Button>
        <Button disabled={disabled||!reason.trim()} onClick={()=>submit('UNDO')}>Confirm undo</Button></div>}</>}
    {action.feedback}
    <h3>Transfers</h3>
    {data.entries.filter(e=>e.kind!=='CLOSE').map(e=><div key={e.id} className="bar-line"><div><strong>{e.document_no} · {e.name}</strong>
      <p>{e.bottles} bottles · {e.staff} · {e.reason} {e.received_by&&'Received by '+e.received_by}</p></div>
      {!issuing&&can('BAR_RECEIVE')&&e.kind==='ISSUE'&&!e.received_by&&<Button disabled={action.busy||picked.length>0} onClick={()=>void post('RECEIVE',[{itemId:e.item_id,entryId:e.id}])}>Acknowledge</Button>}</div>)}
  </section>;
}

const reports=['Store stock','Counter stock','Issues','Returns','Consumption','Wastage','Adjustments','Reconciliation'] as const;
export function BarReports({branch,from,to,scope}:{branch:string;from:string;to:string;scope:string}) {
  const {can}=useWorkspace();
  const [item,setItem]=useState('ALL');
  const visible=reports.filter(r=>r==='Store stock'?can('BAR_VIEW'):r==='Issues'||r==='Returns'||can('BAR_COUNTER'));
  const [tab,setTab]=useState<typeof reports[number]>(visible[0]);
  const [search,setSearch]=useState('');
  const action=useAction();
  const {data,loading,error,reload}=useLoad(()=>api.barStock(branch,from,to,true),[branch,from,to]);
  if(error) return <LoadError error={error} retry={reload}/>;
  if(!data||loading) return <Loading text="Loading bar reports…"/>;
  const items=data.items.filter(i=>item==='ALL'||i.id===item);
  const stock=items.map(i=>{
    const base={item:i.name,bottle_ml:i.bottle_ml};
    if(tab==='Store stock') return {...base,opening:i.store_open,purchased:i.purchased,supplier_returns:i.supplier_returns,adjustments:i.adjustments,issued:i.issued,returned:i.returned,closing:i.store_close,minimum:i.minimum_bottles};
    const ml=closing(i);
    if(tab==='Counter stock') return {...base,full_bottles:unopened(i),loose_ml:looseStock(i),closing_ml:ml};
    return {...base,opening_ml:i.opening_ml,issued_ml:i.issued*i.bottle_ml,returned_ml:i.returned*i.bottle_ml,
      consumed_bottles:Math.floor(i.consumed_ml/i.bottle_ml),consumed_additional_ml:i.consumed_ml%i.bottle_ml,
      consumed_ml:i.consumed_ml,waste_ml:i.waste_ml,adjustment_ml:i.counter_adjustment_ml||0,closing_ml:ml};
  });
  const events=data.entries.filter(e=>(item==='ALL'||e.item_id===item)&&
    (tab==='Issues'?e.kind==='ISSUE':tab==='Returns'?e.kind==='RETURN':e.kind==='CLOSE'&&!e.draft&&(tab!=='Wastage'||e.waste_ml>0)))
    .map(e=>({date:e.business_date,document:e.document_no,item:e.name,bottle_ml:e.bottle_ml,
      ...(e.kind==='CLOSE'?{consumed_bottles:Math.floor(e.consumed_ml/e.bottle_ml),
        consumed_additional_ml:e.consumed_ml%e.bottle_ml,consumed_ml:e.consumed_ml,waste_ml:e.waste_ml}:
        {bottles:e.bottles,total_ml:e.bottles*e.bottle_ml,...(e.kind==='ISSUE'?{received_by:e.received_by||'Pending'}:{})}),
      staff:e.staff,remarks:e.reason,updated:new Date(e.updated_at).toLocaleString()}));
  const adjustments=(data.counterAdjustments||[]).filter(e=>item==='ALL'||e.item_id===item)
    .map(e=>({date:e.business_date,item:e.name,before_ml:e.before_ml,after_ml:e.after_ml,
      adjustment_ml:e.after_ml-e.before_ml,staff:e.staff,reason:e.reason}));
  const rows:Record<string,unknown>[]=(tab==='Adjustments'?adjustments:tab.endsWith('stock')||tab==='Reconciliation'?stock:events).filter(row=>matchesReport(search,row));
  const columns=Object.keys(rows[0]||{});
  const totals:Record<string,number>={records:rows.length};
  for(const column of columns) {
    if(!['bottle_ml','minimum','loose_ml','full_bottles','counted_ml'].includes(column)&&typeof rows[0][column]==='number')
      totals[column]=rows.reduce((sum,row)=>sum+Number(row[column]),0);
  }
  const title=(c:string)=>c.replaceAll('_',' ');
  return <section className="card inventory-form">
    <div className="inventory-form-grid">
      <Field label="Item"><select value={item} onChange={e=>setItem(e.target.value)}><option value="ALL">All items</option>{data.items.map(i=><option key={i.id} value={i.id}>{i.name}</option>)}</select></Field>
      <Field label="Bar report"><select value={tab} onChange={e=>{setTab(e.target.value as typeof tab);setSearch('');}}>{visible.map(r=><option key={r}>{r}</option>)}</select></Field>
      <Field label="Search bar results"><input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></Field>
      <Button disabled={!rows.length||action.busy} onClick={()=>void action.run(()=>downloadReportExcel({title:'Bar · '+tab,scope,from,to,rows,columns,totals}))}>Export Excel</Button>
      <Refresh busy={loading} onClick={reload}/>
    </div>
    {action.feedback}
    <p>{tab==='Store stock'?'Quantities in whole bottles.':'Only posted entries affect balances.'} {rows.length} results</p>
    {(tab==='Consumption'||tab==='Reconciliation')&&<p>Consumed bottles and additional ml are calculated from total consumption using the bottle size.</p>}
    {rows.length?<div className="table-scroll"><table className="data-table compact-records"><thead><tr>{columns.map(c=><th key={c}>{title(c)}</th>)}</tr></thead>
      <tbody><PaginatedRows key={tab+search} rows={rows} columns={columns.length} renderRow={row=><tr key={String(row.document||'')+row.item}>{columns.map(c=><td key={c} data-label={title(c)}>{String(row[c])}</td>)}</tr>}/></tbody>
    </table></div>:<Empty title="No matching records" text="Check the branch, item and dates."/>}
  </section>;
}
