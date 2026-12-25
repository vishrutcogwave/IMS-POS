import { ManualBillDialog } from './OpenBill';
import './bill-edit.css';
import { CoverScanner } from './CoverScanner';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { ArrowRight, Banknote, Check, CreditCard, FilePenLine, Plus, Printer, ReceiptText, Search, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from './api';
import { categoryGroupIds, itemCategoryIds } from './types';
import { discountInputMaximum, discountLimitAmount, discountLimitText, discountShares } from './discount';
import { qrSvgData } from './qrCode';
import { brandTitle } from './Brand';
import type { Bill, BillChargeMaster, BillExtraCharge, CoverPass, MenuItem, Outlet, Payment } from './types';
import { activeLine, Badge, Button, cents, CheckField, dateTime, Empty, Field, itemName, label, LoadError, Loading, Modal, number, PageHeader, PaginatedRows, ReasonDialog, Refresh, useAction, useLoad, useMoney, useWorkspace } from './ui';

const paymentLabel = (method: string, outlet?: Pick<Outlet, 'payment_method_labels'>) => outlet?.payment_method_labels?.[method] || label(method);
function paymentQrPayload(target: string | undefined, amount: number) {
  if (!target || !Number.isFinite(amount) || amount <= 0) return '';
  return `upi://pay?pa=${target}&am=${amount.toFixed(2)}&cu=INR`;
}
function qrImage(payload: string) {
  try { return payload ? 'data:image/svg+xml,' + encodeURIComponent(qrSvgData(payload)) : ''; }
  catch { return payload ? 'ERROR' : ''; }
}

export function BillsPage({ initialBillId, initialSettle = false }: { initialBillId?: string; initialSettle?: boolean }) {
  const { outletId } = useWorkspace(); const format = useMoney(); const state = useLoad(() => api.bills(outletId), [outletId]);
  const [selected, setSelected] = useState(initialBillId || ''); const [filter, setFilter] = useState('all'); const [search, setSearch] = useState('');
  const [settleTarget, setSettleTarget] = useState(initialSettle ? initialBillId : undefined);
  useEffect(() => { if (initialBillId) { setSelected(initialBillId); setSettleTarget(initialSettle ? initialBillId : undefined); } }, [initialBillId, initialSettle]);
  const bills = state.data || [];
  const owing = (bill: Bill) => bill.status === 'OPEN' ? number(bill.total) : bill.status === 'PAID' && number(bill.balance_due) > 0 ? number(bill.balance_due) : 0;
  const balanceAction = (bill: Bill) => bill.status === 'PAID' && Math.abs(number(bill.balance_due)) >= 0.005;
  const visible = bills.filter(bill => (filter === 'all' ||
    (filter === 'unpaid' ? bill.status === 'OPEN' || owing(bill) > 0 :
      filter === 'balance-due' ? balanceAction(bill) : bill.status === filter)) &&
    `${bill.bill_number} ${bill.order_number || ''}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="page"><PageHeader eyebrow="A PERFECT FINISH" title="Bills" description="Review, split and settle. Every receipt keeps a clear trail." actions={<Refresh onClick={state.reload} busy={state.loading} />} /><div className="bills-summary"><div><span className="stat-icon orange"><ReceiptText size={20} /></span><span>Awaiting settlement<strong>{bills.filter(b => b.status === 'OPEN' || owing(b) > 0).length} bills</strong></span></div><div><span className="stat-icon green"><Banknote size={20} /></span><span>Outstanding total<strong>{format(bills.reduce((s, b) => s + owing(b), 0))}</strong></span></div><p>Includes bills returned by the current outlet.<br />For date-based settled sales, use Reports.</p></div><section className="card bills-card"><div className="toolbar"><div className="tabs">{[['all', 'All bills'], ['unpaid', 'Awaiting payment'], ['balance-due', 'Balance due'], ['EDITING', 'Being edited'], ['PAID', 'Paid'], ['CANCELLED', 'Cancelled']].map(([value, title]) => <button key={value} className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{title}</button>)}</div><div className="search-box"><Search size={17} /><input aria-label="Search bills" value={search} onChange={e => setSearch(e.target.value)} placeholder="Bill or order number…" /></div></div>{state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading ? <Loading /> : visible.length ? <div className="table-scroll"><table className="data-table compact-records"><thead><tr><th>Bill</th><th>Order</th><th>Created</th><th>Status</th><th className="align-right">Amount</th><th /></tr></thead><tbody><PaginatedRows rows={visible} columns={6} renderRow={bill => <tr key={bill.id}><td data-label="Bill"><button className="text-button strong" onClick={() => setSelected(bill.id)}>#{bill.bill_number}</button></td><td data-label="Order">#{bill.order_number || bill.order_id.slice(0, 8)}</td><td data-label="Created">{dateTime(bill.created_at)}</td><td data-label="Status"><Badge status={bill.status}>{bill.status === 'PAID' && Math.abs(number(bill.balance_due)) >= 0.005 ? number(bill.balance_due) > 0 ? 'Balance due' : 'Refund due' : bill.non_chargeable && bill.status === 'PAID' ? 'Completed' : undefined}</Badge></td><td data-label="Amount" className="align-right strong">{format(bill.total)}{balanceAction(bill) && <small className="bill-balance-note">{number(bill.balance_due) > 0 ? 'Collect ' : 'Refund '}{format(Math.abs(number(bill.balance_due)))}</small>}</td><td data-label="Action"><button className="text-button" onClick={() => setSelected(bill.id)}>View bill <ArrowRight size={16} /></button></td></tr>} /></tbody></table></div> : <Empty title="No bills on the table" text="Send all order items to the kitchen, then create a bill from Point of sale. Receipts appear here automatically." />}</section>{selected && <BillDialog key={selected} id={selected} initialSettle={selected === settleTarget} onClose={() => { setSelected(''); setSettleTarget(undefined); state.reload(); }} onChanged={state.reload} />}</div>;
}
function BillDialog({ id, initialSettle = false, onClose, onChanged }: { id: string; initialSettle?: boolean; onClose: () => void; onChanged: () => void }) {
  const { can, navigate, outletId } = useWorkspace(); const format = useMoney(); const state = useLoad(() => api.bill(id), [id]); const [mode, setMode] = useState<'view' | 'settle' | 'cancel' | 'modify' | 'discount' | 'edit-items' | 'adjustment' | 'correct-payment' | 'reverse' | 'reprint' | 'print-preview'>('view'); const [notice, setNotice] = useState('');
  const settleRequested = useRef(initialSettle);
  const bill = state.data; const closeAction = () => { setMode('view'); state.reload(); onChanged(); };
  const update = (value: Bill) => { state.setData(value); onChanged(); };
  const settlementCheck = useAction(state.reload);
  const openSettlement = () => void settlementCheck.run(async () => {
    const latest = await api.bill(id);
    update(latest);
    if (latest.status === 'OPEN') setMode('settle');
    else if (latest.status === 'PAID' && Math.abs(number(latest.balance_due)) >= 0.005 && can('BILL_MODIFY')) setMode('adjustment');
    else { setMode('view'); setNotice('Bill status refreshed. No payment was recorded.'); }
  });
  const orderId = bill?.order_id;
  const routing = useLoad(() => orderId ? api.printPcStatus(outletId, orderId) : Promise.resolve(undefined), [outletId, orderId]);
  const paired = routing.data?.paired;
  const billPrintJobs = routing.data?.jobs?.filter(job => job.reference_id === id) ?? [];
  const { reload: reloadPrinting, loading: loadingPrinting } = routing;
  useEffect(() => {
    if (!orderId || loadingPrinting) return;
    const timer = window.setTimeout(reloadPrinting, 3000);
    return () => window.clearTimeout(timer);
  }, [orderId, loadingPrinting, reloadPrinting]);
  useEffect(() => {
    if (!bill) return;
    if (settleRequested.current) {
      settleRequested.current = false;
      if (bill.status === 'OPEN') setMode('settle');
      else if (bill.status === 'PAID' && Math.abs(number(bill.balance_due)) >= 0.005 && can('BILL_MODIFY')) setMode('adjustment');
    }
    if (mode === 'settle' && bill.status !== 'OPEN') setMode('view');
  }, [bill, mode, can]);
  useEffect(() => { if (bill?.status === 'EDITING' && mode === 'view') setMode('edit-items'); }, [bill?.status, mode]);
  if (bill && mode === 'settle' && bill.status === 'OPEN') return <SettlementDialog bill={bill} onClose={closeAction} onReprinted={value => { update(value); reloadPrinting(); setNotice(''); }}
    onSaved={value => { update(value); setMode('view'); setNotice(value.receipt_auto_printed ? bill.non_chargeable ? 'NC bill completed. A zero-amount receipt was queued; physical printing is not confirmed.' : 'Payment recorded. A receipt print job was queued; physical printing is not confirmed.' : 'Payment recorded. Automatic receipt printing is off; an authorized staff member can queue a reprint.'); }} onConflict={closeAction} />;
  if (bill && mode === 'correct-payment') return <SettlementDialog bill={bill} correction onClose={closeAction}
    onSaved={value => { update(value); setMode('view'); setNotice(value.receipt_auto_printed ? 'Payment correction saved. A corrected receipt was queued; physical printing is not confirmed.' : 'Payment correction saved. Automatic receipt printing is off; an authorized staff member can queue a reprint.'); }} onConflict={closeAction} />;
  if (bill && mode === 'reverse') return <PaidReversalDialog bill={bill} reopen={false}
    onClose={closeAction} onSaved={value => {
      update(value);
      setNotice(bill.non_chargeable ? 'NC bill voided.' : 'Refund recorded and bill cancelled.');
    }} />;
  if (bill && mode === 'adjustment') return <BillAdjustmentDialog bill={bill} onClose={closeAction} onSaved={value => { update(value); setMode('view'); setNotice('Bill balanced. Collection or refund and the corrected receipt are recorded.'); }} />;
  if (bill && mode === 'cancel') return <ReasonDialog title="Cancel bill?" text={bill.order?.service_mode === "OPEN_BILL" ? "Cancel this manual bill and close its order. Enter a reason for the bill history." : "This reopens the order and cancels its unpaid bills together. Enter a reason for the bill history."} danger onClose={closeAction} onConfirm={async reason => update(await api.cancelBill(bill.id, bill.version, reason))} />;
  if (bill && ['modify','discount','edit-items','adjustment'].includes(mode) && !can('BILL_MODIFY')) return <Modal title="Permission required" onClose={closeAction}><p>This login does not have permission to modify bills.</p></Modal>;
  if (bill && mode === 'modify') return <Modal title="Modify bill" subtitle={`Bill #${bill.bill_number}`} onClose={closeAction}>
    <div className="bill-dialog-actions">
      {(bill.order?.service_mode !== 'OPEN_BILL' || can('OPEN_BILL')) && can('BILL') && can('BILL_MODIFY') && can('CANCEL') && <Button className="secondary" onClick={() => setMode('edit-items')}>Add or remove items</Button>}
      {!bill.non_chargeable && !(bill.status === 'PAID' && bill.payments?.some(p => p.method === 'Cover pass' && cents(p.amount) === cents(bill.total))) && <Button className="secondary" onClick={() => setMode(bill.status === 'PAID' ? 'correct-payment' : 'settle')}>{bill.status === 'PAID' ? 'Correct payment mode' : 'Choose payment mode'}</Button>}
      {bill.status !== 'PAID' && can('DISCOUNT') && can('BILL_MODIFY') && can('CANCEL') && <Button className="secondary" onClick={() => setMode('discount')}>Change discount</Button>}
    </div>
  </Modal>;
  if (bill && mode === 'discount') return <ModifyBillDialog bill={bill} onClose={closeAction} onSaved={update} />;
  const ItemEditor = bill?.order?.service_mode === 'OPEN_BILL' ? ManualBillDialog : BillItemsDialog;
  if (bill && mode === 'edit-items') return <ItemEditor bill={bill} onClose={closeAction} onSaved={value => {
    update(value);
    const due = number(value.balance_due);
    if (value.status === 'PAID' && Math.abs(due) >= 0.005) setMode('adjustment');
    else { setMode('view'); setNotice('Bill items updated. The bill number and order history are unchanged; no KOT was sent.'); }
  }} />;
  if (bill && mode === 'print-preview') return <ReasonDialog title="Print unpaid bill" text="Queue a copy of this unpaid bill preview. This does not settle the bill and does not confirm physical printing." onClose={closeAction} onConfirm={async reason => { await api.printBillPreview(bill.id, reason); setNotice('Unpaid bill preview queued for printing.'); }} />;
  if (bill && mode === 'reprint') return <ReasonDialog title="Queue a receipt reprint" text="The original immutable receipt and bill reference will be used. This queues a new copy and does not confirm physical printing." onClose={closeAction} onConfirm={async reason => { await api.reprintBill(bill.id, reason); setNotice('Receipt reprint queued. Check the local print agent for output.'); }} />;
  return <Modal title={bill ? `Bill #${bill.bill_number}` : 'Opening bill'} subtitle={bill?.status === 'PAID' ? (Math.abs(number(bill.balance_due)) >= 0.005 ? 'Receipt with balance adjustment' : 'Settled receipt') : bill?.status === 'CANCELLED' ? 'Cancelled bill record' : 'Bill details'} onClose={onClose} wide>{state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading ? <Loading /> : bill && <><div className="bill-dialog-toolbar"><Badge status={bill.status}>{bill.status === 'PAID' && Math.abs(number(bill.balance_due)) >= 0.005 ? number(bill.balance_due) > 0 ? 'Balance due' : 'Refund due' : bill.non_chargeable && bill.status === 'PAID' ? 'Completed' : undefined}</Badge><span className="muted small-text">{bill.status === 'PAID' && bill.settled_at ? 'Settled ' + dateTime(bill.settled_at) : dateTime(bill.created_at)}</span>{paired ? bill.status === 'PAID' ? can('REPRINT_BILL') && (number(bill.balance_due) ? can('BILL_MODIFY') && <Button className="subtle" onClick={() => setMode('adjustment')}><Printer size={16} />Resolve balance</Button> : <Button className="subtle" onClick={() => setMode('reprint')}><Printer size={16} />Print receipt copy</Button>) : bill.status === 'OPEN' && can('PRINT_BILL') && <Button className="subtle" onClick={() => setMode('print-preview')}><Printer size={16} />Print bill</Button> : (bill.status === 'PAID' ? can('REPRINT_BILL') : can('PRINT_BILL')) && (number(bill.balance_due) ? can('BILL_MODIFY') && <Button className="subtle" onClick={() => setMode('adjustment')}><Printer size={16} />Resolve balance</Button> : <Button className="subtle" onClick={() => window.print()}><Printer size={16} />Browser print</Button>)}</div>{settlementCheck.feedback}{notice && <div className="notice success"><Check size={18} /><span>{notice}</span></div>}{bill.status === "PAID" && Math.abs(number(bill.balance_due)) >= 0.005 && <div className="notice warning"><strong>{number(bill.balance_due) > 0 ? "Collect: " : "Refund: "}{format(Math.abs(number(bill.balance_due)))}</strong>{can('BILL_MODIFY') && <Button className="secondary" onClick={() => setMode("adjustment")}>Record balance</Button>}</div>}<Receipt bill={bill} />{bill.reversal && <div className="notice info"><div><strong>{bill.non_chargeable ? 'NC bill voided' : 'Refund recorded'}</strong><p>{bill.reversal.reason}{bill.reversal.refund_reference && ' · Reference ' + bill.reversal.refund_reference} · {dateTime(bill.reversal.created_at)}</p></div></div>}<div className="bill-dialog-actions">{bill.status === 'OPEN' && <><Button disabled={settlementCheck.blocked} busy={settlementCheck.busy} onClick={openSettlement}><CreditCard size={18} />{bill.non_chargeable ? 'Complete NC bill' : 'Settle bill'}</Button>{can('BILL_MODIFY') && <Button className="secondary" onClick={() => setMode('modify')}><FilePenLine size={16} />Modify bill</Button>}{can('CANCEL') && <button className="text-button danger-text" onClick={() => setMode('cancel')}>Cancel bill</button>}</>}{bill.status === 'PAID' && can('CANCEL') && <>{can('BILL_MODIFY') && <Button className="secondary" onClick={() => setMode('modify')}><FilePenLine size={16} />Modify bill</Button>}<button className="text-button danger-text" onClick={() => setMode('reverse')}>{bill.non_chargeable ? 'Void NC bill' : 'Cancel paid bill'}</button></>}{!paired && can('REPRINT_BILL') && bill.status === 'PAID' && (number(bill.balance_due) ? can('BILL_MODIFY') && <Button className="secondary" onClick={() => setMode('adjustment')}><Printer size={16} />Resolve balance</Button> : <Button className="secondary" onClick={() => setMode('reprint')}><Printer size={16} />Queue reprint</Button>)}{bill.order?.service_mode !== 'OPEN_BILL' && can('ORDER') && <button className="text-button" onClick={() => { onClose(); navigate({ page: 'pos', orderId: bill.order_id }); }}>View order <ArrowRight size={15} /></button>}</div>{paired ? <div aria-label="Bill print status">
      {billPrintJobs.map(job => <p key={job.id} className={job.status === 'NEEDS_REVIEW' || job.status === 'FAILED' ? 'notice warning' : 'small-text muted'}>
        <strong>{job.document_type.replaceAll('_', ' ')} · {job.id.slice(0, 8)}</strong> —
        {job.status === 'NEEDS_REVIEW' ? 'Needs review. Check the physical printer before resending.' :
          job.status === 'SENT_TO_PRINTER' ? 'Sent to printer' :
          job.status === 'FAILED' ? 'Print failed. ' + (job.error ?? '') :
          routing.data?.online ? 'Queued for printing' : 'Queued. Branch print PC is offline.'}
      </p>)}
    </div> : <p className="small-text muted">Browser printing never marks a hardware job as printed.</p>}</>}</Modal>;
}
function Receipt({ bill }: { bill: Bill }) {
  const { session, outlet } = useWorkspace(); const format = useMoney(); const tenant = bill.tenant || session.tenant;
  const charges = bill.extra_charges || []; const items = (bill.items || []).filter(activeLine);
  const itemSubtotal = Math.max(0, number(bill.subtotal) - charges.reduce((sum, charge) => sum + number(charge.amount), 0));
  const totalQuantity = items.reduce((sum, item) => sum + number(item.quantity), 0);
  const roundOff = number(bill.round_off_amount ?? bill.rounding);
  const qrState = useLoad(() => api.paymentQrTargets(), [bill.id]);
  const qrPayload = bill.status === 'OPEN' && !bill.non_chargeable ? paymentQrPayload(qrState.data?.upiId, number(bill.total)) : '';
  const qr = qrImage(qrPayload);
  const outletName = bill.outlet?.name || outlet?.name || '';
  const tableName = bill.order?.table_name
    ? `Dine In: ${bill.order.table_section ? `${bill.order.table_section} · ` : ''}${bill.order.table_name}`
    : bill.order?.service_mode ? label(bill.order.service_mode) : '';
  const title = bill.status === 'CANCELLED' ? 'CANCELLED BILL' : bill.non_chargeable ? 'NC BILL' : bill.status === 'PAID' ? 'RECEIPT' : 'UNPAID BILL';
  return <article className="receipt printable-target">
    <header className="receipt-header">
      <div className="receipt-brand">{tenant.name}</div>
      {outletName && outletName.toLocaleLowerCase() !== tenant.name.toLocaleLowerCase() && <p>{outletName}</p>}
      {(tenant.receipt_address || bill.receipt_address) && <p className="pre-line">{tenant.receipt_address || bill.receipt_address}</p>}
      {(tenant.tax_number || bill.tax_number) && <p><strong>GSTIN:</strong> {tenant.tax_number || bill.tax_number}</p>}
      {tenant.phone && <p>Ph: {tenant.phone}</p>}
    </header>
    <div className="receipt-title">{title}</div>
    <div className="receipt-meta">
      <span>Bill #{bill.bill_number}</span><span>{tableName}</span>
      <span>Waiter: {bill.order?.waiter_name || '—'}</span><span>Pax: {bill.order?.covers ?? '—'}</span>
      <span className="receipt-meta-wide">{dateTime(bill.created_at)}</span>
      <span className="receipt-meta-wide">Order: {bill.order?.order_number || bill.order_number || bill.order_id.slice(0, 8)}</span>
      {bill.order?.customer_name && <span className="receipt-meta-wide">Name: {bill.order.customer_name}</span>}
      {bill.order?.customer_phone && <span className="receipt-meta-wide">Mobile: {bill.order.customer_phone}</span>}
    </div>
    <table className="receipt-table">
      <thead><tr><th>Item</th><th>Qty.</th><th className="align-right">Price</th><th className="align-right">Amount</th></tr></thead>
      <tbody>{items.map((line, i) => {
        const quantity = number(line.quantity);
        const amount = number(line.total ?? line.line_total ?? number(line.unit_price) * quantity);
        const price = number(line.unit_price) || (quantity ? amount / quantity : amount);
        return <tr key={line.id || i}>
          <td>{itemName(line)}{line.variant && <small>{line.variant}</small>}{!!line.modifiers?.length && <small>{line.modifiers.map(m => typeof m === 'string' ? m : m.name).join(', ')}</small>}</td>
          <td data-label="Qty.">{line.quantity}</td><td data-label="Price" className="align-right">{format(price)}</td><td data-label="Amount" className="align-right">{format(amount)}</td>
        </tr>;
      })}</tbody>
    </table>
    <div className="receipt-totals">
      <div className="receipt-subtotal"><span>Total Qty: {totalQuantity}</span><span>Sub Total</span><span>{format(itemSubtotal)}</span></div>
      {charges.map(charge => <div key={charge.masterId}><span>{charge.name}{charge.rate != null ? ` ${charge.rate}%` : ''}</span><span>{format(charge.amount)}</span></div>)}
      {number(bill.discount) !== 0 && <div><span>Discount</span><span>− {format(bill.discount)}</span></div>}
      {bill.tax_breakdown?.map(t=><Fragment key={String(t.rate)}>
        <div><span>CGST @ {number(t.componentRate)}%</span><span>{format(t.cgst)}</span></div>
        <div><span>SGST @ {number(t.componentRate)}%</span><span>{format(t.sgst)}</span></div>
      </Fragment>)}
      {!bill.tax_breakdown?.length && number(bill.tax)!==0 && <div><span>Tax</span><span>{format(bill.tax)}</span></div>}
      {roundOff !== 0 && <div><span>Round off</span><span>{roundOff > 0 ? '+ ' : '− '}{format(Math.abs(roundOff))}</span></div>}
      <div className="receipt-grand"><strong>Grand Total</strong><strong>{format(bill.total)}</strong></div>
      {bill.payments?.map((payment, i) => <div className="receipt-payment" key={i}><span>{bill.payments?.length === 1 ? 'Paid via ' : ''}{paymentLabel(payment.method, bill.outlet || outlet)}{payment.reference && <small>Ref: {payment.reference}</small>}</span><span>{format(payment.amount)}</span></div>)}
      {bill.adjustments?.map(adjustment => <div key={adjustment.id}><span>{number(adjustment.delta) < 0 ? 'Refund' : 'Additional collection'}{adjustment.method ? ' · ' + paymentLabel(adjustment.method, bill.outlet || outlet) : ''}{adjustment.reference && <small>Ref: {adjustment.reference}</small>}</span><span>{format(Math.abs(number(adjustment.delta)))}</span></div>)}
      {bill.change !== undefined && <div><span>Cash change</span><span>{format(bill.change)}</span></div>}
    </div>
    {qr && qr !== 'ERROR' && <div className="receipt-upi-qr"><img src={qr} alt={`Scan to pay ${format(bill.total)} by UPI`} /><strong>Scan to pay {format(bill.total)} by UPI</strong></div>}
    <footer>{tenant.receipt_footer || bill.receipt_footer || 'Thank you for dining with us.'}<small>{brandTitle}</small></footer>
  </article>;
}
type BillEditLine = { uiKey: string; billItemId?: string; menuItemId: string; categoryId?: string; groupId?: string; quantity: number; variant: string; modifiers: string[] };

export function BillItemPicker({ items, value, fallbackName, label, onChange }: {
  items: MenuItem[]; value: string; fallbackName?: string; label: string; onChange: (item: MenuItem) => void;
}) {
  const id = useId(); const [open, setOpen] = useState(false); const [query, setQuery] = useState(''); const [active, setActive] = useState(0);
  const selected = items.find(item => item.id === value);
  const matches = items.filter(item => `${item.name} ${(item.variants || []).map(v => v.name).join(' ')}`.toLowerCase().includes(query.trim().toLowerCase()));
  const shown = matches.slice(0, 50);
  useEffect(() => {
    if (open) document.getElementById(`${id}-option-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, id]);
  function choose(item: MenuItem) { onChange(item); setQuery(''); setOpen(false); setActive(0); }
  return <div className="bill-item-picker" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) { setOpen(false); setQuery(''); }
  }}>
    <label htmlFor={id}>{label}</label>
    <div className="bill-item-search"><Search size={16} aria-hidden="true" />
      <input id={id} role="combobox" aria-expanded={open} aria-controls={`${id}-options`} aria-autocomplete="list"
        aria-activedescendant={open && shown[active] ? `${id}-option-${active}` : undefined}
        placeholder="Search menu items…" value={open ? query : selected?.name || fallbackName || ''}
        onFocus={() => { setOpen(true); setQuery(''); setActive(0); }}
        onClick={() => { if (!open) { setOpen(true); setQuery(''); setActive(0); } }}
        onChange={event => { setQuery(event.target.value); setOpen(true); setActive(0); }}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); setQuery(''); }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault(); setOpen(true); setActive(i => Math.max(0, Math.min(shown.length - 1, i + (event.key === 'ArrowDown' ? 1 : -1))));
          }
          if (event.key === 'Enter' && open) { event.preventDefault(); if (shown[active]) choose(shown[active]); }
        }} />
    </div>
    {open && <div className="bill-item-options" id={`${id}-options`} role="listbox" aria-label={label}>
      {shown.map((item, index) => <button type="button" role="option" aria-selected={item.id === value} id={`${id}-option-${index}`} tabIndex={-1}
        className={index === active ? 'highlighted' : ''} key={item.id} onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
        <span>{item.name}</span>{!!item.variants?.length && <small>{item.variants.map(v => v.name).join(' · ')}</small>}
      </button>)}
      {!shown.length && <p>No matching items. Try another name.</p>}
      {matches.length > shown.length && <p>Type more to narrow the results.</p>}
    </div>}
  </div>;
}
function BillItemsDialog({ bill, onClose, onSaved }: { bill: Bill; onClose: () => void; onSaved: (bill: Bill) => void }) {
  const { outletId } = useWorkspace(); const format = useMoney(); const catalog = useLoad(() => api.catalog(outletId), [outletId]); const action = useAction(onClose); const nextKey = useRef(0);
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<BillEditLine[]>(() => (bill.items || []).map((line, index) => ({
    uiKey: `existing-${index}`,
    billItemId: line.bill_item_id, menuItemId: line.menu_item_id, categoryId: line.category_id, quantity: line.quantity,
    variant: line.variant || '', modifiers: (line.modifiers || []).map(m => typeof m === 'string' ? m : m.name),
  })));
  const menu = catalog.data?.items || [];
  const availableCategories = new Set(catalog.data?.categories.filter(category => category.available).map(category => category.id));
  const changeLine = (index: number, patch: Partial<BillEditLine>) => setLines(rows => rows.map((line, i) => i === index ? { ...line, ...patch } : line));
  async function save() {
    const result = await api.modifyBillItems(bill.id, bill.version, reason.trim(), lines.map(({ uiKey, ...line }) => line));
    if (result) onSaved(result);
  }
  return <Modal title={`Edit bill #${bill.bill_number}`} subtitle="Changes apply to this bill only. The order and kitchen tickets will not be changed or reprinted." onClose={onClose} wide noClose={action.busy}>
    {catalog.error ? <LoadError error={catalog.error} retry={catalog.reload} /> : catalog.loading ? <Loading /> : <form onSubmit={e => { e.preventDefault(); if (reason.trim().length >= 3 && lines.length) void action.run(save); }}>
      <div className="notice info">Add, remove, or change billed items here. No new KOT is created. The bill number stays #{bill.bill_number}.</div>
      <div className="bill-edit-lines">{lines.map((line, index) => {
        const item = menu.find(row => row.id === line.menuItemId);
        const original = bill.items?.find(row => row.bill_item_id === line.billItemId && !!line.billItemId);
        const sameSelection = original && original.menu_item_id === line.menuItemId && (original.variant || '') === line.variant &&
          JSON.stringify((original.modifiers || []).map(m => typeof m === 'string' ? m : m.name).sort()) === JSON.stringify([...line.modifiers].sort());
        const unitPrice = sameSelection ? number(original.unit_price) : number(item?.variants?.find(v => v.name === line.variant)?.price ?? item?.price) +
          (item?.modifiers || []).filter(m => line.modifiers.includes(m.name)).reduce((sum, m) => sum + number(m.price), 0);
        const choices = menu.filter(row => (row.available && itemCategoryIds(row).some(id => availableCategories.has(id))) || row.id === line.menuItemId);
        return <section className="bill-edit-line" key={line.uiKey}>
          <BillItemPicker label={`Item ${index + 1}`} items={choices} value={line.menuItemId} fallbackName={original?.name || original?.item_name} onChange={selected => {
            if (selected.id !== line.menuItemId) changeLine(index, { menuItemId: selected.id, billItemId: undefined, categoryId: itemCategoryIds(selected).find(id => availableCategories.has(id)), groupId: undefined, variant: '', modifiers: [] });
          }} />
          {!line.billItemId && item && itemCategoryIds(item).filter(id => availableCategories.has(id)).length > 1 && <Field label="Order category"><select value={line.categoryId || itemCategoryIds(item).find(id => availableCategories.has(id))} onChange={e => changeLine(index, { categoryId: e.target.value, groupId: undefined })}>{itemCategoryIds(item).filter(id => availableCategories.has(id)).map(id => <option key={id} value={id}>{catalog.data?.categories.find(category => category.id === id)?.name}</option>)}</select></Field>}
          {!line.billItemId && item && (() => {
            const category = catalog.data?.categories.find(row => row.id === (line.categoryId || itemCategoryIds(item).find(id => availableCategories.has(id))));
            const groups = category ? categoryGroupIds(category) : [];
            return groups.length > 1 && <Field label="Order group"><select value={line.groupId || groups[0]} onChange={e => changeLine(index, { groupId: e.target.value })}>{groups.map(id => <option key={id} value={id}>{catalog.data?.groups?.find(group => group.id === id)?.name}</option>)}</select></Field>;
          })()}
          <Field label="Quantity"><input type="number" required min={1} max={999} value={line.quantity} onChange={e => changeLine(index, { quantity: Number(e.target.value) })} /></Field>
          {(!!item?.variants?.length || !!line.variant) && <Field label="Variant"><select value={line.variant} onChange={e => changeLine(index, { variant: e.target.value })}><option value="">Default{item ? ` · ${format(item.price)}` : ''}</option>{line.variant && !item?.variants?.some(v => v.name === line.variant) && <option value={line.variant}>{line.variant} · previously billed</option>}{item?.variants?.map(option => <option key={option.name} value={option.name}>{option.name} · {format(option.price)}</option>)}</select></Field>}
          {!!item?.modifiers?.length && <Field label="Modifiers"><select multiple value={line.modifiers} onChange={e => changeLine(index, { modifiers: Array.from(e.currentTarget.selectedOptions, option => option.value) })}>{item.modifiers.map(option => <option key={option.name} value={option.name}>{option.name} · {String(option.price)}</option>)}</select></Field>}
          {line.menuItemId && <div className="bill-edit-price"><span>Unit rate <strong>{format(unitPrice)}</strong></span><span>Line amount <strong>{format(unitPrice * line.quantity)}</strong></span></div>}
          <button className="icon-button danger-text" type="button" aria-label={`Remove item ${index + 1}`} onClick={() => setLines(rows => rows.filter((_, i) => i !== index))}><Trash2 size={18} /></button>
        </section>;
      })}</div>
      <Button type="button" className="secondary" onClick={() => setLines(rows => [...rows, { uiKey: `new-${nextKey.current++}`, menuItemId: '', quantity: 1, variant: '', modifiers: [] }])}><Plus size={16} />Add item</Button>
      <Field label="Reason for bill change"><textarea required minLength={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} placeholder="For example: customer requested one more item" /></Field>
      {action.feedback}<div className="modal-actions"><Button type="button" className="subtle" onClick={onClose}>Cancel</Button><Button busy={action.busy} disabled={action.blocked || !lines.length || lines.some(line => !line.menuItemId) || reason.trim().length < 3}><Check size={17} />Save bill changes</Button></div>
    </form>}
  </Modal>;
}
function BillAdjustmentDialog({ bill, onClose, onSaved }: { bill: Bill; onClose: () => void; onSaved: (bill: Bill) => void }) {
  const { outlet } = useWorkspace(); const format = useMoney(); const action = useAction(onClose);
  const amount = Math.abs(number(bill.balance_due)); const collecting = number(bill.balance_due) > 0;
  const methods = bill.outlet?.payment_methods || outlet?.payment_methods || []; const [method, setMethod] = useState(methods.includes('CASH') ? 'CASH' : methods[0] || '');
  const [reference, setReference] = useState(''); const [reason, setReason] = useState(''); const [confirmed, setConfirmed] = useState(false);
  const valid = !!method && reason.trim().length >= 3 && confirmed && (method !== 'CARD' || !!reference.trim()) && (collecting || !!reference.trim());
  return <Modal title={collecting ? 'Collect the remaining amount' : 'Refund the difference'} subtitle={`Bill #${bill.bill_number} · ${bill.bill_number} remains the same`} onClose={onClose} noClose={action.busy}>
    <div className={`settlement-total ${collecting ? '' : 'refund-total'}`}><span>{collecting ? 'Collect from the customer' : 'Refund to the customer'}</span><strong>{format(amount)}</strong></div>
    <p>{collecting ? 'The revised bill total is higher than the amount already paid. Collect this balance from the customer.' : 'The revised bill total is lower than the amount already paid. Refund this difference to the customer.'}</p>
    <Field label={collecting ? 'Collection method' : 'Refund method'}><select value={method} onChange={e => setMethod(e.target.value)} required>{methods.map(value => <option key={value} value={value}>{paymentLabel(value, bill.outlet || outlet)}</option>)}</select></Field>
    <Field label={collecting ? 'Transaction reference (Card required)' : 'Refund reference'}><input value={reference} onChange={e => { setReference(e.target.value); setConfirmed(false); }} required={!collecting || method === 'CARD'} placeholder="Optional for cash or UPI" /></Field>
    <Field label="Reason"><textarea value={reason} onChange={e => setReason(e.target.value)} required minLength={3} maxLength={500} /></Field>
    <CheckField label={collecting ? `I confirm ${format(amount)} was collected from the customer.` : `I confirm ${format(amount)} was refunded to the customer.`} checked={confirmed} onChange={setConfirmed} />
    {action.feedback}<div className="modal-actions"><Button className="subtle" onClick={onClose}>Back to bill</Button><Button busy={action.busy} disabled={action.blocked || !valid} onClick={() => void action.run(async () => { const value = await api.adjustBillBalance(bill.id, bill.version, reason.trim(), method, reference.trim(), confirmed); onSaved(value); })}>{collecting ? 'Record collection' : 'Record refund'}</Button></div>
  </Modal>;
}
function SettlementDialog({ bill, onClose, onSaved, onReprinted, onConflict, correction = false }: {
  bill: Bill; onClose: () => void; onSaved: (bill: Bill) => void; onReprinted?: (bill: Bill) => void;
  onConflict: () => void; correction?: boolean;
}) {
  const { outlet, outletId, session, can } = useWorkspace(); const format = useMoney(); const methods = bill.outlet?.payment_methods || outlet?.payment_methods || [];
  const chargeState = useLoad(() => api.billChargeMasters(outletId), [outletId]);
  const canDiscount = !correction && !bill.non_chargeable && can('DISCOUNT');
  const baseCents = (bill.items || []).map(line => cents(line.unit_price) * line.quantity);
  const totalBaseCents = baseCents.reduce((sum, amount) => sum + amount, 0);
  const itemSubtotal = totalBaseCents / 100;
  const discountCapAmount = discountLimitAmount(session.user, itemSubtotal);
  const [discountType, setDiscountType] = useState<'AMOUNT' | 'PERCENT'>('AMOUNT');
  const [discountValue, setDiscountValue] = useState(String(number(bill.discount)));
  const [charges, setCharges] = useState<BillExtraCharge[]>(() => bill.extra_charges || []);
  const [chargeToAdd, setChargeToAdd] = useState('');
  const chargeMasters = (chargeState.data || []).filter((master: BillChargeMaster) => master.active && master.rate != null);
  const rawDiscount = Number(discountValue || 0);
  const maximum = discountInputMaximum(session.user, itemSubtotal, discountType, number(bill.discount));
  const validDiscount = Number.isFinite(rawDiscount) && rawDiscount >= 0 && rawDiscount <= maximum &&
    Math.abs(cents(rawDiscount) / 100 - rawDiscount) < 1e-8;
  const percentOf = (base: number, rate: number) => Math.floor((base * cents(rate) + 5000) / 10000);
  const discountCents = !validDiscount ? cents(bill.discount) :
    discountType === 'PERCENT' ? percentOf(totalBaseCents, rawDiscount) : cents(rawDiscount);
  const discountChanged = discountCents !== cents(bill.discount);
  const discountWithinLimit = validDiscount && discountCents <= Math.max(cents(discountCapAmount), cents(bill.discount));
  const chargeBase = Math.max(0, totalBaseCents - discountCents);
  const calculatedCharges = charges.map(charge => charge.rate == null ? charge :
    { ...charge, amount: percentOf(chargeBase, number(charge.rate)) / 100 });
  const chargeCents = calculatedCharges.reduce((sum, charge) => sum + cents(charge.amount), 0);
  const savedCharges = bill.extra_charges || [];
  const changed = discountChanged || charges.length !== savedCharges.length ||
    charges.some(charge => !savedCharges.some(saved => saved.masterId === charge.masterId));
  // Preserve the tax assigned to each split until the discount actually changes.
  let taxCents = cents(bill.tax);
  if (discountChanged && totalBaseCents) {
    const shares = discountShares(baseCents, totalBaseCents, discountCents);
    taxCents = (bill.items || []).reduce((sum, line, i) => sum + percentOf(baseCents[i] - shares[i], number(line.tax_rate)), 0);
  }
  const exactDueCents = totalBaseCents - discountCents + taxCents + chargeCents;
  const currentDueCents = correction ? cents(bill.total) : bill.non_chargeable ? 0 :
    bill.rounding_enabled ? Math.floor((exactDueCents + 50) / 100) * 100 : exactDueCents;
  const currentDue = currentDueCents / 100;
  const previousCover = correction ? number(bill.payments?.find(p => p.method === 'Cover pass')?.amount ?? 0) : 0;
  const lookup = useRef(0);
  const billing = { discountType, discountValue: rawDiscount, extraChargeIds: charges.map(charge => charge.masterId) };
  const first = methods.includes('CASH') ? 'CASH' : methods[0] || '';
  const originalPayments = correction && !!bill.payments?.length ? bill.payments.filter(p => p.method !== 'Cover pass') : undefined;
  const [rows, setRows] = useState<Payment[]>(originalPayments ?? [{ method: first, amount: number(bill.total), reference: '' }]);
  const initialCash = originalPayments?.filter(row => row.method === 'CASH').reduce((sum, row) => sum + number(row.amount), 0);
  const [tendered, setTendered] = useState(initialCash ? String(initialCash + number(bill.change ?? 0)) : first === 'CASH' ? String(bill.total) : '');
  const [coverPassCode, setCoverPassCode] = useState('');
  const [passes, setPasses] = useState<{pass: CoverPass; amount: string}[]>([]);
  const [coverPassError, setCoverPassError] = useState('');
  const [verifyingPass, setVerifyPass] = useState(false);
  const [scanning, setScanning] = useState(false);
  const applied = passes.reduce((sum, row) => sum + (Number.isFinite(cents(row.amount)) ? cents(row.amount) : 0), 0);
  const passDeduction = applied / 100;
  const amountsValid = applied <= currentDueCents && passes.every(({pass, amount}) =>
    /^\d+(?:\.\d{1,2})?$/.test(amount) && cents(amount) > 0 && cents(amount) <= cents(pass.remaining_amount));
  const passValid = !scanning && !coverPassCode.trim() && amountsValid &&
    (!passes.length || session.tenant.cover_charges_enabled);
  const canAddPass = !verifyingPass && !scanning && amountsValid && applied < currentDueCents && passes.length < 20;
  async function verifyCoverPass(raw = coverPassCode) {
    const code = raw.trim().toUpperCase();
    if (!code || verifyingPass) return;
    setScanning(false);
    setCoverPassCode(code);
    setCoverPassError('');
    if (passes.some(row => row.pass.pass_code === code)) {
      setCoverPassError('This pass is already on the bill.');
      return;
    }
    const attempt = ++lookup.current;
    setVerifyPass(true);
    try {
      const pass = await api.verifyCoverPass(outletId, code);
      if (attempt !== lookup.current) return;
      const amount = (Math.min(cents(pass.remaining_amount), currentDueCents - applied) / 100).toFixed(2);
      setPasses(list => [...list, { pass, amount }]);
      setCoverPassCode('');
      setConfirmed(false);
    } catch (e: any) {
      if (attempt === lookup.current) setCoverPassError(e.message || 'Invalid or exhausted cover pass.');
    } finally {
      if (attempt === lookup.current) setVerifyPass(false);
    }
  }
  const effectiveDue = (currentDueCents - cents(previousCover + (amountsValid ? passDeduction : 0))) / 100;
  const zeroBill = effectiveDue === 0 && (!correction || previousCover > 0);
  const [reason, setReason] = useState(''); const [confirmed, setConfirmed] = useState(false); const action = useAction(onConflict);

  useEffect(() => {
    if (!correction && rows.length === 1) {
      setRows(current => current.length === 1 ? [{ ...current[0], amount: effectiveDue.toFixed(2) }] : current);
      if (rows[0]?.method === 'CASH') setTendered(effectiveDue.toFixed(2));
    }
  }, [effectiveDue, correction]);
  const allocated = rows.reduce((sum, r) => sum + cents(r.amount), 0); const cash = rows.filter(r => r.method === 'CASH').reduce((sum, r) => sum + cents(r.amount), 0); const remaining = cents(effectiveDue) - allocated; const hasCard = rows.some(r => r.method === 'CARD'); const tenderedCents = tendered === '' ? 0 : cents(tendered);
  const valid = rows.length > 0 && remaining === 0 && rows.every(r => methods.includes(r.method) && Number.isFinite(number(r.amount)) && (cents(effectiveDue) === 0 ? number(r.amount) >= 0 : number(r.amount) > 0) && (r.method !== 'CARD' || !!r.reference?.trim())) && (!cash || tendered !== '' && tenderedCents >= cash) && (!hasCard || confirmed) && discountWithinLimit;
  const edit = (index: number, patch: Partial<Payment>) => { setRows(list => list.map((p, i) => i === index ? { ...p, ...patch } : p)); setConfirmed(false); };
  const canReprint = !!onReprinted && bill.status === 'OPEN' && !bill.non_chargeable && !correction &&
    can('BILL') && can('BILL_MODIFY') && can('PRINT_BILL');
  const canSubmit = !verifyingPass && passValid && !action.blocked && discountWithinLimit && (zeroBill || valid) && (!correction || reason.trim().length >= 3);
  const [printing, setPrinting] = useState(false);
  function adjustmentChanged() {
    action.clear();
    setConfirmed(false);
  }
  function addCharge() {
    const selected = chargeMasters.find(master => master.id === chargeToAdd);
    if (!selected) return;
    const saved = savedCharges.find(charge => charge.masterId === selected.id);
    setCharges(current => [...current, saved ?? { masterId: selected.id, name: selected.name, rate: selected.rate, amount: 0 }]);
    setChargeToAdd('');
    adjustmentChanged();
  }
  async function saveAndReprint() {
    if (!canReprint || !changed || !discountWithinLimit || !onReprinted) return;
    setPrinting(true);
    try {
      const saved = await api.saveAndReprintBill(bill.id, bill.version, billing, currentDue);
      setCharges(saved.extra_charges || []);
      setChargeToAdd('');
      setConfirmed(false);
      onReprinted(saved);
    } finally { setPrinting(false); }
  }
  async function submit() {
    const payments = zeroBill ? [] : rows.map(r => ({ method: r.method, amount: number(r.amount), reference: r.reference?.trim() || '' }));
    const cashTendered = !zeroBill && cash ? number(tendered) : undefined;
    onSaved(await (correction ? api.correctBillPayment(bill.id, bill.version, payments, reason.trim(), cashTendered)
      : api.settle(bill.id, bill.version, payments, cashTendered, billing, passes.map(row => ({code: row.pass.pass_code, amount: Number(row.amount)})))));
  }
  const title = correction ? 'Correct recorded payment' : bill.non_chargeable ? 'Complete NC bill' : 'Settle bill';
  return <Modal title={title} subtitle={`Bill #${bill.bill_number}`} onClose={onClose} wide noClose={action.busy}>
    <div className="settlement-total"><span>{correction ? 'Recorded bill total' : 'Amount to settle'}</span><strong>{format(currentDue)}</strong><Badge status={correction ? 'PAID' : 'BILL_PENDING'} /></div>
    <form id="settle-bill" onSubmit={e => { e.preventDefault(); if (canSubmit) void action.run(submit); }}>
      <fieldset disabled={action.blocked}>
      {!correction && !bill.non_chargeable && <section className="bill-options-panel settlement-adjustments" onChange={adjustmentChanged}>
        <h3>Bill adjustments</h3>
        {canDiscount ? <div className="form-grid">
          <Field label="Discount type">
            <select value={discountType} onChange={e => setDiscountType(e.target.value as 'AMOUNT' | 'PERCENT')}>
              <option value="AMOUNT">Amount</option>
              <option value="PERCENT">Percentage</option>
            </select>
          </Field>
          <Field label={discountType === 'PERCENT' ? `Discount (%) · max ${maximum}%` : `Discount amount · max ₹${maximum.toFixed(2)}`}>
            <input type="number" min={0} max={maximum} step="0.01" value={discountValue}
              onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}
              onChange={e => setDiscountValue(e.target.value)} />
          </Field>
        </div> : <p>Discount {format(bill.discount)}. This login cannot change the discount.</p>}
        {session.tenant.cover_charges_enabled && <section className="cover-pass-integration">
          <h3>Cover passes</h3>
          <div className="cover-pass-row">
            <input aria-label="Cover pass / Advance code" maxLength={32} autoComplete="off" value={coverPassCode}
              disabled={!canAddPass && !coverPassCode} onChange={e => {
                lookup.current++; setVerifyPass(false); setCoverPassCode(e.target.value); setCoverPassError('');
              }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (canAddPass) void verifyCoverPass(); } }}
              placeholder="e.g. CP-123456" />
            <Button type="button" className="subtle" busy={verifyingPass} disabled={!canAddPass || !coverPassCode.trim()} onClick={() => void verifyCoverPass()}>Verify</Button>
            <Button type="button" className="secondary" disabled={!canAddPass || !!coverPassCode.trim()} onClick={() => setScanning(true)}>Scan QR</Button>
            {coverPassCode && <button type="button" onClick={() => {lookup.current++;setVerifyPass(false);setCoverPassCode('');setCoverPassError('');}}>Clear</button>}
          </div>
          {scanning && <CoverScanner onRead={code => void verifyCoverPass(code)} onClose={() => setScanning(false)} />}
          {coverPassError && <div className="notice error" role="alert">{coverPassError}</div>}
          {passes.map(({pass,amount}, i) => <div key={pass.id} className="cover-credit">
            <div><strong>{pass.customer_name}</strong> · …{pass.pass_code.slice(-6)}<br/>Available balance {format(pass.remaining_amount)}</div>
            <Field label="Amount to redeem">
              <input type="number" step="0.01" min="0.01" max={Math.min(number(pass.remaining_amount), currentDue)}
                value={amount} disabled={verifyingPass || scanning} onChange={e => {
                  setConfirmed(false); setPasses(passes.map((r,k)=>i===k?{...r,amount:e.target.value}:r));
                }} />
            </Field>
            <button type="button" disabled={verifyingPass || scanning} aria-label={'Remove pass for '+pass.customer_name}
              onClick={() => {setConfirmed(false);setPasses(passes.filter((_,k)=>i!==k));}}>Remove</button>
          </div>)}
          {!amountsValid && <p role="alert">Check each pass balance and the adjusted bill total.</p>}
          {passes.length===20 && <p>Maximum 20 passes per bill.</p>}
        </section>}
        <div className="charge-picker">
          <Field label="Add service charge">
            <select value={chargeToAdd} onChange={e => setChargeToAdd(e.target.value)}>
              <option value="">{chargeState.loading ? 'Loading service charges…' : 'Select a service charge…'}</option>
              {chargeMasters.filter(master => !charges.some(charge => charge.masterId === master.id)).map(master =>
                <option key={master.id} value={master.id}>{master.name} · {master.rate}%</option>)}
            </select>
          </Field>
          <Button type="button" className="secondary" disabled={!chargeToAdd} onClick={addCharge}>Add service charge</Button>
        </div>
        {chargeState.error && <LoadError error={chargeState.error} retry={chargeState.reload} />}
        {!chargeState.loading && !chargeState.error && chargeMasters.length === 0 &&
          <p className="small-text muted">No active service charges are configured for this outlet. Add them in Masters → Service charges.</p>}
        {calculatedCharges.length > 0 && <div className="selected-bill-charges">
          {calculatedCharges.map(charge => <div key={charge.masterId}>
            <span>{charge.name}{charge.rate != null ? ` · ${charge.rate}%` : ''}</span>
            <strong>{format(charge.amount)}</strong>
            <button type="button" className="text-button danger-text" onClick={() => {
              adjustmentChanged();
              setCharges(current => current.filter(row => row.masterId !== charge.masterId));
            }}>Remove</button>
          </div>)}
        </div>}
        {!discountWithinLimit && <div className="notice error">Enter a discount between 0 and {discountType === 'PERCENT' ? maximum + '%' : format(maximum)} with up to two decimal places.</div>}
      </section>}
      {(previousCover > 0 || passValid && passDeduction > 0) && <p role="status">Cover pass {format(previousCover || passDeduction)} · Remaining to collect {format(effectiveDue)}</p>}
      {zeroBill ? <p>{currentDue ? 'Fully covered. No additional payment required.' : 'Complete this zero-amount bill to close it without collecting payment.'}</p> : <>
              <div className="section-heading"><h3>Payment allocation</h3><button className="text-button" type="button" disabled={!methods.length} onClick={() => { setRows(r => [...r, { method: methods[0], amount: Math.max(0, remaining / 100), reference: '' }]); setConfirmed(false); }}><Plus size={15} />Add payment</button></div>{!methods.length && <div className="notice error">No payment methods are configured for this outlet.</div>}{rows.map((row, i) => <div className="payment-allocation" key={i}><div className="payment-row"><Field label={`Payment ${i + 1}`}><select value={row.method} onChange={e => edit(i, { method: e.target.value, reference: '' })} required><option value="" disabled>Select method</option>{methods.map(m => <option key={m} value={m}>{paymentLabel(m, bill.outlet || outlet)}</option>)}</select></Field><Field label="Amount"><input type="number" min={cents(currentDue) === 0 ? 0 : 0.01} step="0.01" required value={row.amount} onChange={e => edit(i, { amount: e.target.value })} /></Field><Field label={row.method === 'CARD' ? 'Card confirmation reference *' : row.method === 'UPI' ? 'UPI reference (optional)' : 'Reference (optional)'}><input value={row.reference || ''} onChange={e => edit(i, { reference: e.target.value })} required={row.method === 'CARD'} placeholder={row.method === 'UPI' ? 'UTR / transaction reference (optional)' : row.method === 'CARD' ? 'Terminal approval reference' : 'Reference (optional)'} /></Field><button className="icon-button" type="button" disabled={rows.length === 1} aria-label={`Remove payment ${i + 1}`} onClick={() => { setRows(r => r.filter((_, n) => n !== i)); setConfirmed(false); }}><Trash2 size={17} /></button></div></div>)}<div className={`allocation-balance ${remaining === 0 ? 'balanced' : ''}`}><span>{remaining < 0 ? 'Over-allocated' : 'Remaining to allocate'}</span><strong>{format(Math.abs(remaining) / 100)}</strong></div>{cash > 0 && <div className="cash-panel"><Field label="Cash tendered by guest"><input type="number" min={cash / 100} step="0.01" required value={tendered} onChange={e => setTendered(e.target.value)} /></Field><div><small>Expected cash change</small><strong>{format(Math.max(0, tenderedCents - cash) / 100)}</strong><small>Final change is confirmed by the server.</small></div></div>}{hasCard && <div className="manual-confirmation"><div><ShieldCheck size={21} /><div><strong>Card payment confirmation required</strong><p>Verify each Card payment on the terminal. Card references and this checkbox are required. UPI and Cash references are optional.</p></div></div><CheckField label="I have verified that every Card payment above was successfully received outside the POS." checked={confirmed} onChange={setConfirmed} /></div>}{correction && <Field label="Required audit reason"><textarea value={reason} onChange={e => setReason(e.target.value)} minLength={3} maxLength={500} required /></Field>}
      </>}
      </fieldset>
    </form>
    {correction && <div className="notice info small-text">Enter how the payment was actually received. The correction updates the recorded payment and queues a corrected receipt.</div>}
    <div className="modal-actions settlement-actions">
      <div className="settlement-feedback">{action.feedback}</div>
      <Button type="button" className="subtle" onClick={onClose} disabled={action.busy}>Back to bill</Button>
      {canReprint && <Button type="button" className="secondary" busy={printing} disabled={action.blocked || !discountWithinLimit || !changed}
        title={changed ? 'Save changes and print the unpaid bill' : 'Change the discount or service charges to print a revised bill'}
        onClick={() => void action.run(saveAndReprint, `Saved ${format(currentDue)} and queued for printing. Bill remains open.`)}>
        <Printer size={17} />Save &amp; Bill Reprint
      </Button>}
      <Button type="submit" form="settle-bill" busy={action.busy && !printing} disabled={!canSubmit}>
        <Check size={17} />{correction ? 'Save payment correction' : zeroBill ? 'Complete bill' : `Record ${format(effectiveDue)} payment`}
      </Button>
    </div>
  </Modal>;
}
function PaidReversalDialog({ bill, reopen, onClose, onSaved }: {
  bill: Bill; reopen: boolean; onClose: () => void; onSaved: (bill: Bill) => void;
}) {
  const format = useMoney();
  const cover = number(bill.payments?.find(p => p.method === 'Cover pass')?.amount ?? 0);
  const [reference, setReference] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  return <ReasonDialog title={bill.non_chargeable ? 'Void NC bill' : reopen ? 'Reverse payment and edit items' : 'Cancel paid bill'}
    text={cover > 0 && cover === number(bill.total) ? `Return ${format(cover)} to the original cover pass(es) with expiry unchanged. No external payment to refund.` : bill.non_chargeable ? (reopen ? 'Void the NC bill and reopen the order for item changes.' : 'The voided NC bill will stay in bill history.') : `Record a completed refund of ${format(number(bill.total) - cover)}. ${cover ? format(cover) + ' will return to the original cover pass(es) with expiry unchanged.' : ''} ${reopen ? 'The full refund is recorded, then the same bill number is reopened for item changes.' : 'The cancelled bill and original payment remain in history.'}`}
    danger onClose={onClose} onConfirm={async reason => {
      if (!bill.non_chargeable && (!confirmed || !reference.trim())) throw new Error('Confirm the full refund and enter its reference.');
      onSaved(await api.reverseBill(bill.id, bill.version, reason, reference.trim(), reopen));
    }}>
    {!bill.non_chargeable && <><Field label={cover === number(bill.total) && cover > 0 ? 'Cover reversal reference' : 'Refund reference'}><input value={reference} onChange={e => { setReference(e.target.value); setConfirmed(false); }} maxLength={160} required /></Field>
    <CheckField label={cover ? "I confirm the cover reversal and any external refund." : "I confirm the full refund was completed outside the POS."} checked={confirmed} onChange={setConfirmed} /></>}
  </ReasonDialog>;
}
function ModifyBillDialog({ bill, onClose, onSaved }: { bill: Bill; onClose: () => void; onSaved: (bill: Bill) => void }) {
  const { session } = useWorkspace();
  const [discount, setDiscount] = useState(number(bill.discount));
  return <ReasonDialog title="Modify bill discount" text="Only unpaid standalone bills can be modified. Split bills must be cancelled and regenerated. The server recalculates totals from immutable items and records the change." onClose={onClose} onConfirm={async reason => onSaved(await api.modifyBill(bill.id, bill.version, reason, discount))}><Field label="New discount amount" hint={`This login’s limit is ${discountLimitText(session.user)}.`}><input type="number" required min={0} max={discountInputMaximum(session.user, number(bill.subtotal), 'AMOUNT', number(bill.discount))} step="0.01" value={discount} onChange={e => setDiscount(Number(e.target.value))} /></Field></ReasonDialog>;
}
