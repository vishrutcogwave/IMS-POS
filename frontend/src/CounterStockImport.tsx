import { useState } from 'react';
import { api } from './api';
import { Button, Field, PaginatedRows, useAction } from './ui';
import { downloadCounterWorkbook, readCounterWorkbook, type CounterChange, type CounterLine } from './counterStockWorkbook';

export function CounterStockImport({branch,onSaved}:{branch:string;onSaved:()=>void}) {
  const action=useAction();
  const [pending,setPending]=useState<{date:string;lines:CounterLine[];changes:CounterChange[]}|null>(null);
  const [reason,setReason]=useState('');
  const [error,setError]=useState('');
  const [reading,setReading]=useState(false);
  async function download() {
    setError('');
    await action.run(async()=>downloadCounterWorkbook(await api.counterStock(branch)));
  }
  async function read(file:File) {
    setPending(null);setReason('');setError('');action.clear();setReading(true);
    try {
      const {date,lines}=await readCounterWorkbook(file,branch);
      if(!lines.length) {setError('No quantities changed in this workbook.');return;}
      if(lines.length>500) throw new Error('Update up to 500 items per upload.');
      const result=await action.run(()=>api.previewCounterStock({branchId:branch,date,lines}));
      if(result) setPending({date,lines,changes:result.changes});
    } catch(e) {setError(e instanceof Error?e.message:'Could not read workbook.');}
    finally {setReading(false);}
  }
  async function save() {
    if(!pending||!reason.trim())return;
    const result=await action.run(()=>api.applyCounterStock({branchId:branch,date:pending.date,lines:pending.lines,reason}), 'Bar Counter stock updated.');
    if(result) {setPending(null);setReason('');onSaved();}
  }
  return <section className="card inventory-form">
    <div className="section-heading"><div><h2>Bar Counter stock Excel</h2>
      <p>Download current balances, edit full bottles and loose ml, then upload to review changes.</p></div>
      <Button className="subtle" disabled={action.busy||reading||!branch} onClick={()=>void download()}>Download stock Excel</Button>
    </div>
    <label className="field inventory-upload"><span>Upload edited stock Excel</span>
      <input type="file" accept=".xlsx" disabled={action.busy||reading||!branch} onChange={e=>{const file=e.target.files?.[0];if(file)void read(file);e.currentTarget.value='';}}/>
      <small>Up to 500 changed items and 5 MB. Quantities replace the current counter balance.</small>
    </label>
    {error&&<div className="notice error" role="alert">{error}</div>}
    {action.feedback}
    {pending&&<div className="inventory-import-preview">
      <h3>Review stock adjustments · {pending.date}</h3>
      <p>Only the selected branch changes. Main Bar stock stays unchanged.</p>
      <div className="table-scroll"><table className="data-table compact-records"><thead><tr><th>Item</th><th>Current ml</th><th>New ml</th><th>Difference ml</th></tr></thead>
        <tbody><PaginatedRows rows={pending.changes} columns={4} renderRow={r=><tr key={r.itemId}>
          <td data-label="Item">{r.name}</td><td data-label="Current ml">{r.beforeMl}</td><td data-label="New ml">{r.afterMl}</td>
          <td data-label="Difference ml">{r.differenceMl>0?'+':''}{r.differenceMl}</td></tr>}/></tbody></table></div>
      <Field label="Adjustment reason"><input value={reason} onChange={e=>setReason(e.target.value)} maxLength={500} placeholder="Reason for stock count correction"/></Field>
      <div className="inventory-actions"><Button className="subtle" disabled={action.busy} onClick={()=>{setPending(null);setReason('');action.clear();}}>Cancel</Button>
        <Button disabled={action.busy||reason.trim().length<3||!pending.changes.length} onClick={()=>void save()}>Confirm stock update</Button></div>
    </div>}
  </section>;
}
