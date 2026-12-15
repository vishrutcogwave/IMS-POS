import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api } from './api';
import { discountInputMaximum } from './discount';
import type { Bill } from './types';
import { Button, LoadError, Loading, Modal, PageHeader, useAction, useLoad, useMoney, useWorkspace } from './ui';
import './open-bill.css';

const blank = () => ({ name: '', quantity: '1', rate: '', taxId: '' });
type Line = ReturnType<typeof blank>;
type EditProps = { bill: Bill; onClose: () => void; onSaved: (bill: Bill) => void };

export function ManualBillDialog(props: EditProps) {
  return <Modal title="Edit Open Bill" subtitle={props.bill.bill_number} onClose={props.onClose}>
    <ManualForm edit={props}/>
  </Modal>;
}

export function OpenBillPage() {
  const { outlet } = useWorkspace();
  return <div className="page">
    <PageHeader eyebrow={outlet?.name} title="Open Bill" description="Enter a one-time sale. No table, kitchen ticket or stock deduction."/>
    <section className="card manual-card"><ManualForm/></section>
  </div>;
}

// Allocate discount paise by largest remainder, in the same order as OperationsMoney.
function shares(bases: number[], subtotal: number, discount: number) {
  if (!subtotal || !discount) return bases.map(() => 0);
  const products = bases.map(base => BigInt(base) * BigInt(discount));
  const values = products.map(p => Number(p / BigInt(subtotal)));
  const left = discount - values.reduce((a,b) => a+b, 0);
  products.map((p,i) => ({ i, remainder: Number(p % BigInt(subtotal)) }))
    .sort((a,b) => b.remainder - a.remainder).slice(0,left).forEach(({i}) => values[i]++);
  return values;
}

function ManualForm({ edit }: { edit?: EditProps }) {
  const { outletId, session, navigate, can } = useWorkspace();
  const format = useMoney();
  const action = useAction();
  const bill = edit?.bill;
  const options = useLoad(() => Promise.all([api.openBillTaxes(outletId), api.billChargeMasters(outletId)]), [outletId]);
  const [lines,setLines] = useState<Line[]>(() => bill?.items?.map(item => ({
    name: item.name || '', quantity: String(item.quantity), rate: String(item.unit_price), taxId: item.tax_id || ''
  })) || [blank()]);
  const [name,setName] = useState('');
  const [phone,setPhone] = useState('');
  const [reason,setReason] = useState('');
  const [excluded,setExcluded] = useState<string[]>([]);
  const [kind,setKind] = useState<'AMOUNT'|'PERCENT'>('AMOUNT');
  const [value,setValue] = useState(String(bill?.discount || 0));
  if (options.error) return <LoadError error={options.error} retry={options.reload}/>;
  if (!options.data) return <Loading/>;
  const [taxes,masters] = options.data;
  const charges = masters.filter(c => c.active && c.rate != null);
  const selected = charges.filter(c => !excluded.includes(c.id));
  const bases = lines.map(l => Math.round(Number(l.rate)*100) * Number(l.quantity));
  const valid = lines.every((l,i) => l.name.trim() && Number.isInteger(+l.quantity) && +l.quantity > 0 && +l.quantity <= 999 &&
    +l.rate > 0 && +l.rate < 10000000 && Number.isSafeInteger(bases[i]) && (!l.taxId || taxes.some(t => t.id === l.taxId)));
  const subtotal = bases.reduce((a,b) => a+b,0);
  const maximum = discountInputMaximum(session.user, subtotal/100, kind);
  const discount = Math.round(kind === 'AMOUNT' ? +value*100 : subtotal*Math.round(+value*100)/10000);
  const ready = valid && subtotal <= 9999999999 && discount <= subtotal && discount >= 0 && (edit ? !!reason.trim() : +value <= maximum);
  const split = ready ? shares(bases, subtotal, discount) : bases.map(() => 0);
  const percentage = (base: number, rate: unknown) => Math.round(base*Math.round(Number(rate)*100)/10000);
  const tax = lines.reduce((sum,l,i) => sum + percentage(bases[i]-split[i], taxes.find(t => t.id === l.taxId)?.rate || 0),0);
  const service = bill ? (bill.extra_charges || []).reduce((sum,c) => sum + (c.rate == null ? Math.round(+c.amount*100) : percentage(subtotal-discount,c.rate)),0)
    : selected.reduce((sum,c) => sum + percentage(subtotal-discount,c.rate),0);
  const gross = subtotal-discount+tax+service;
  const total = (bill?.rounding_enabled ?? session.tenant.round_off_enabled) ? Math.round(gross/100)*100 : gross;
  const change = (index: number, patch: Partial<Line>) => setLines(lines.map((l,i) => i === index ? {...l,...patch} : l));
  function save(settle: boolean) {
    if (!ready || action.blocked) return;
    const items = lines.map(l => ({ name:l.name.trim(), quantity:+l.quantity, rate:+l.rate, taxId:l.taxId || null }));
    void action.run(async () => {
      if (edit) {
        edit.onSaved(await api.editOpenBill(edit.bill.id,edit.bill.version,reason.trim(),items));
        return;
      }
      const result = await api.openBill({outletId, items, customerName:name.trim(), customerPhone:phone.trim(),
        discountType:kind, discountValue:+value, extraCharges:selected.map(c => ({masterId:c.id}))});
      navigate({page:'bills', billId:result.id, settleBill:settle});
    });
  }
  return <form className="manual-form" onSubmit={e => {
    e.preventDefault();
    save((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'settle');
  }}>
    <fieldset disabled={action.busy}>
      {!edit && <div className="manual-pair">
        <label className="field">Customer name<input placeholder="Walk-in" maxLength={120} value={name} onChange={e => setName(e.target.value)}/></label>
        <label className="field">Phone<input type="tel" placeholder="Optional" maxLength={40} value={phone} onChange={e => setPhone(e.target.value)}/></label>
      </div>}
      {lines.map((line,i) => <div className="manual-line" key={i}>
        <label className="field">Item name<input required maxLength={160} placeholder="Describe the item" value={line.name} onChange={e => change(i,{name:e.target.value})}/></label>
        <label className="field">Qty<input required type="number" min="1" max="999" value={line.quantity} onChange={e => change(i,{quantity:e.target.value})}/></label>
        <label className="field">Rate<input required type="number" min="0.01" max="9999999.99" step="0.01" placeholder="0.00" value={line.rate} onChange={e => change(i,{rate:e.target.value})}/></label>
        <label className="field">Tax<select value={line.taxId} onChange={e => change(i,{taxId:e.target.value})}>
          <option value="">No tax</option>
          {line.taxId && !taxes.some(t => t.id === line.taxId) && <option disabled value={line.taxId}>Select a new tax</option>}
          {taxes.map(t => <option key={t.id} value={t.id}>{t.name} · {t.rate}%</option>)}
        </select></label>
        <strong>{format(bases[i]/100)}</strong>
        <button type="button" className="icon-button" disabled={lines.length===1} aria-label={'Remove item '+(i+1)} onClick={() => setLines(lines.filter((_,j) => j!==i))}><Trash2 size={17}/></button>
      </div>)}
      <Button type="button" className="secondary" disabled={lines.length>=100} onClick={() => setLines([...lines,blank()])}><Plus size={16}/>Add item</Button>
      {!edit && can('DISCOUNT') && <div className="manual-pair">
        <label className="field">Discount type<select value={kind} onChange={e => { setKind(e.target.value as typeof kind); setValue('0'); }}><option value="AMOUNT">Amount</option><option value="PERCENT">Percentage</option></select></label>
        <label className="field">Discount · max {kind==='AMOUNT'?format(maximum):maximum+'%'}<input type="number" min="0" max={maximum} step="0.01" value={value} onChange={e => setValue(e.target.value)}/></label>
      </div>}
      {!edit && charges.map(c => <label className="manual-charge" key={c.id}><input type="checkbox" checked={!excluded.includes(c.id)} onChange={e => setExcluded(e.target.checked?excluded.filter(id=>id!==c.id):[...excluded,c.id])}/>{c.name} · {c.rate}%</label>)}
      {edit && <label className="field">Reason for change<input required maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>}
      <div className="manual-summary">
        <div>Subtotal<span>{format(subtotal/100)}</span></div>
        {!!discount && <div>Discount<span>− {format(discount/100)}</span></div>}
        {!!service && <div>Service charges<span>{format(service/100)}</span></div>}
        <div>Tax<span>{format(tax/100)}</span></div>
        {gross!==total && <div>Round off<span>{format((total-gross)/100)}</span></div>}
        <div>Total<strong>{format(total/100)}</strong></div>
      </div>
      {subtotal>9999999999 && <p role="alert">Subtotal exceeds the Open Bill limit.</p>}
      {discount>subtotal && <p role="alert">Discount exceeds the subtotal.</p>}
      <div className="manual-actions">
        <Button type="submit" className={edit?'':'secondary'} disabled={!ready || action.blocked}>{edit?'Save changes':'Generate bill'}</Button>
        {!edit && <Button type="submit" value="settle" disabled={!ready || action.blocked}>Bill &amp; settle</Button>}
      </div>
    </fieldset>
    {action.feedback}
  </form>;
}
