import { matchesReport, reportPages } from './reportSearch';
import { ReturnToFilters } from './ScrollTabs';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowDownToLine, ArrowLeftRight, ClipboardList, Eye, Pencil, RotateCcw, Save, ShoppingCart } from 'lucide-react';
import { api } from './api';
import { Badge, Button, Empty, Field, LoadError, Loading, Modal, PageHeader, PaginatedRows, Refresh, useAction, useLoad, useWorkspace } from './ui';
import './inventory.css';
import { useInventoryDay } from './InventoryDay';
import { BarReports } from './Bar';

type ReportTab = 'stock' | 'movement' | 'consumption' | 'purchases';
type ConsumptionRecord = { id:string; outlet_id:string; outlet_name:string; menu_item_id:string; menu_item_name:string; menu_quantity:number; note:string; business_at:string; status:string; reversal_reason:string; ingredients:{item:string;quantity:number;unit:string}[] };
type PurchaseReportOrder = Awaited<ReturnType<typeof api.inventoryPurchases>>['orders'][number];

export function InventoryReportsPage() {
  const { session, branchId, can } = useWorkspace();
  const accessibleIds = [...new Set(session.outlets.map(value => value.branch_id))];
  const branches = (session.branches || []).filter(value => accessibleIds.includes(value.id));
  const [selectedBranch, setSelectedBranch] = useState(branchId === 'ALL' ? (branches[0]?.id || '') : branchId);
  const clock=useInventoryDay(selectedBranch);
  const [range,setRange]=useState<{branch:string;from:string;to:string}>();
  const {from,to}=range?.branch===selectedBranch ? range : {from:clock.day?.business_date||'',to:clock.day?.business_date||''};
  const areas:string[]=[];
  const kitchen=can('INVENTORY');
  const mainBar=can('BAR_VIEW')&&can('BAR_REPORT');
  if(kitchen) areas.push('Kitchen');
  if(mainBar) areas.push('Main Bar');
  if(mainBar||(can('BAR_COUNTER')&&can('BAR_REPORT'))) areas.push('Bar reports');
  const [area,setArea]=useState(areas[0]);
  const storeReports=area!=='Bar reports';
  const [revision,refreshBar]=useState(0);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<ReportTab>('stock');
  const [selectedItem, setSelectedItem] = useState('ALL');
  const [selectedSupplier, setSelectedSupplier] = useState('ALL');
  const [viewingPurchase, setViewingPurchase] = useState<PurchaseReportOrder | null>(null);
  const undoAction = useAction();
  const editAction = useAction();
  const [editingConsumption,setEditingConsumption]=useState<ConsumptionRecord|null>(null);
  const [editQuantity,setEditQuantity]=useState('');
  const [editReason,setEditReason]=useState('');
  const [editMessage,setEditMessage]=useState('');

  useEffect(() => setSelectedBranch(branchId === 'ALL' ? (branches[0]?.id || '') : branchId), [branchId, session.outlets]);
  const stock = useLoad(() => storeReports && selectedBranch ? api.inventory(selectedBranch) : Promise.resolve({ items: [], locationId: '', branchId: '' }), [selectedBranch,storeReports]);
  const movements = useLoad(() => storeReports && selectedBranch && from && to ? reportPages(async offset => (await api.inventoryMovements(selectedBranch, from, to, offset)).rows, 2000).then(rows => ({ rows })) : Promise.resolve({ rows: [] }), [selectedBranch, from, to,storeReports]);
  const consumptions = useLoad(() => kitchen && storeReports && selectedBranch && from && to ? reportPages(async offset => (await api.inventoryConsumptions(selectedBranch, from, to, offset)).rows, 1000).then(rows => ({ rows })) : Promise.resolve({ rows: [] }), [selectedBranch, from, to,storeReports]);
  const purchases = useLoad(() => storeReports && selectedBranch && from && to && can('PURCHASE') ? reportPages(async offset => (await api.inventoryPurchases(selectedBranch, offset, from, to)).orders, 200).then(orders => ({ orders })) : Promise.resolve({ orders: [] }), [selectedBranch, from, to,storeReports]);
  const suppliers = useLoad(() => storeReports && selectedBranch && can('PURCHASE') ? api.inventorySuppliers(selectedBranch) : Promise.resolve({ suppliers: [] }), [selectedBranch, can,storeReports]);
  const reload = () => { clock.reload();refreshBar(n=>n+1);stock.reload(); movements.reload(); consumptions.reload(); purchases.reload(); suppliers.reload(); };
  const currentError = tab === 'stock' ? (stock.error || movements.error) : tab === 'movement' ? movements.error : tab === 'consumption' ? consumptions.error : (purchases.error || suppliers.error);
  const currentLoading = tab === 'stock' ? (stock.loading || movements.loading) : tab === 'movement' ? movements.loading : tab === 'consumption' ? consumptions.loading : (purchases.loading || suppliers.loading);
  const branch = branches.find(value => value.id === selectedBranch);
  const reportItems = (stock.data?.items || []).filter(i=>Boolean(i.bottle_ml)===(area!=='Kitchen'));
  const scopedItems = selectedItem === 'ALL' ? reportItems : reportItems.filter(item => item.id === selectedItem);
  const scopedMovements = (movements.data?.rows || []).filter(m=>Boolean(m.bottle_ml)===(area!=='Kitchen')).filter(row => selectedItem === 'ALL' || row.inventory_item_id === selectedItem);
  const scopedConsumptions = (consumptions.data?.rows || []).filter(row => selectedItem === 'ALL' || row.ingredients.some(ingredient => reportItems.some(item => item.id === selectedItem && item.name === ingredient.item)));
  const scopedOrders = (purchases.data?.orders || []).filter(o=>Boolean(o.lines[0]?.bottleMl)===(area!=='Kitchen')).filter(order => {
    const createdDate = order.business_date;
    return createdDate >= from && createdDate <= to
      && (selectedSupplier === 'ALL' || order.supplier_id === selectedSupplier)
      && order.lines.some(line => selectedItem === 'ALL' || line.inventoryItemId === selectedItem);
  });
  const submitConsumptionEdit=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(!editingConsumption)return;
    const result=await editAction.run(()=>api.editInventoryConsumption(editingConsumption.id,{menuQuantity:Number(editQuantity),reason:editReason.trim()}),'Consumption corrected; the stock ledger has been adjusted.');
    if(result){setEditMessage(`${editingConsumption.menu_item_name} consumption corrected.`);setEditingConsumption(null);setEditQuantity('');setEditReason('');consumptions.reload();movements.reload();stock.reload();}
  };
  const flows = useMemo(() => {
    const summary = new Map<string, { issued:number; returned:number; opening:number; received:number; supplierReturns:number; consumed:number; consumptionReversed:number; damaged:number; expired:number; wastage:number; lost:number; found:number; corrections:number }>();
    for (const row of scopedMovements) {
      const value=summary.get(row.inventory_item_id)||{issued:0,returned:0,opening:0,received:0,supplierReturns:0,consumed:0,consumptionReversed:0,damaged:0,expired:0,wastage:0,lost:0,found:0,corrections:0};
      const delta=Number(row.quantity_delta)||0, amount=Math.abs(delta);
      switch(row.movement_type){
        case 'BAR_ISSUE': value.issued+=amount; break;
        case 'BAR_RETURN': value.returned+=amount; break;
        case 'OPENING': value.opening+=delta; break;
        case 'RECEIPT': value.received+=delta; break;
        case 'PURCHASE_RETURN': value.supplierReturns+=amount; break;
        case 'CONSUMPTION': value.consumed+=amount; break;
        case 'REVERSAL': value.consumptionReversed+=delta; break;
        case 'CUSTOMER_RETURN': value.corrections+=delta; break;
        case 'DAMAGE': value.damaged+=amount; break;
        case 'EXPIRY': value.expired+=amount; break;
        case 'WASTAGE': value.wastage+=amount; break;
        case 'LOSS': value.lost+=amount; break;
        case 'FOUND': value.found+=delta; break;
        case 'ADJUSTMENT': case 'COUNT_ADJUSTMENT': value.corrections+=delta; break;
      }
      summary.set(row.inventory_item_id,value);
    }
    return summary;
  },[scopedMovements]);

  const filteredItems = scopedItems.filter(item => matchesReport(search, item.name, item.base_unit, item.stock, flows.get(item.id) ?? 0));
  const filteredMovements = scopedMovements.filter(row => matchesReport(search, row, new Date(row.created_at).toLocaleString(),
    row.outlet_name || 'Branch store', row.movement_type === 'CUSTOMER_RETURN' ? 'Stock correction' : ''));
  const filteredConsumptions = scopedConsumptions.filter(row => matchesReport(search, row, new Date(row.business_at).toLocaleString()));
  const filteredOrders = scopedOrders.filter(order => matchesReport(search, order, new Date(order.created_at).toLocaleString()));

  return <div className="page inventory-page inventory-reports-page">
    <PageHeader eyebrow="BRANCH STOCK REPORTS" title="Inventory reports" description={`${branch?.name || 'Selected branch'} · Reports combine activity from every outlet in the branch.`} actions={<Refresh onClick={reload} busy={currentLoading} />} />
    {clock.error&&<LoadError error={clock.error} retry={clock.reload}/>}
    {clock.day&&<p>Business date {clock.day.business_date} · Times in IST</p>}
    {areas.length>1&&<div className="inventory-tabs bar-areas" role="group" aria-label="Inventory report area">
      {areas.map(a=><button key={a} className={area===a?'active':''} aria-pressed={area===a} onClick={()=>{setArea(a);setSelectedItem('ALL');setSelectedSupplier('ALL');setTab('stock');setSearch('');}}>{a}</button>)}
    </div>}
    <ReturnToFilters target="inventory-report-filters" /><section id="inventory-report-filters" tabIndex={-1} className="card inventory-report-filters">{branchId === 'ALL' ? <Field label="Branch"><select value={selectedBranch} onChange={event => setSelectedBranch(event.target.value)}>{branches.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</select></Field> : <div><strong>{branch?.name || 'Current branch'}</strong><small>Includes all outlets in this branch.</small></div>}<div className="inventory-date-filter"><Field label="From"><input type="date" value={from} onChange={event => setRange({branch:selectedBranch,from:event.target.value,to})} /></Field><Field label="To"><input type="date" value={to} onChange={event => setRange({branch:selectedBranch,from,to:event.target.value})} /></Field></div>{storeReports&&<Field label="Item"><select value={selectedItem} onChange={event=>setSelectedItem(event.target.value)}><option value="ALL">All items</option>{reportItems.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>}{tab==='purchases'&&can('PURCHASE')&&<Field label="Supplier"><select value={selectedSupplier} onChange={event=>setSelectedSupplier(event.target.value)}><option value="ALL">All suppliers</option>{(suppliers.data?.suppliers||[]).map(supplier=><option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></Field>}</section>

    {area==='Bar reports'?(selectedBranch&&from&&to&&<BarReports key={selectedBranch+from+to+revision} branch={selectedBranch} from={from} to={to} scope={branch?.name||''}/>):<>
    <div className="inventory-tabs inventory-report-tabs" role="tablist" aria-label="Inventory report type">
      <button type="button" role="tab" aria-selected={tab === 'stock'} className={tab === 'stock' ? 'active' : ''} onClick={() => { setSearch(''); setTab('stock'); }}><ClipboardList size={16} />Stock report</button>
      <button type="button" role="tab" aria-selected={tab === 'movement'} className={tab === 'movement' ? 'active' : ''} onClick={() => { setSearch(''); setTab('movement'); }}><ArrowLeftRight size={16} />Stock movement detail</button>
      {area==='Kitchen'&&<button type="button" role="tab" aria-selected={tab === 'consumption'} className={tab === 'consumption' ? 'active' : ''} onClick={() => { setSearch(''); setTab('consumption'); }}><ArrowDownToLine size={16} />Consumption</button>}
      {can('PURCHASE') && <button type="button" role="tab" aria-selected={tab === 'purchases'} className={tab === 'purchases' ? 'active' : ''} onClick={() => { setSearch(''); setTab('purchases'); }}><ShoppingCart size={16} />Purchases</button>}
    </div>

    <label className="field report-search-filter"><span>Search report results</span>
      <input type="search" placeholder="Search all results…" value={search} onChange={event => setSearch(event.target.value)} />
    </label>
    {currentError && <LoadError error={currentError} retry={reload} />}
    {currentLoading && <Loading text="Loading branch inventory reports…" />}
    {tab === 'stock' && <>
      <section className="card"><div className="section-heading"><div><h2>Current stock on hand & item flow</h2><p>On-hand balances are current. Movement columns cover the selected dates across all outlets.</p></div></div>{filteredItems.length?<div className="table-scroll"><table className="data-table inventory-stock-report-table compact-records"><thead><tr><th>Item</th><th>Unit</th><th>On hand now</th><th>Opening</th><th>Received</th><th>Supplier return</th><th>{area==='Kitchen'?'Consumed':'Issued to counter'}</th><th>{area==='Kitchen'?'Consumption reversed':'Counter returns'}</th><th>Damaged</th><th>Expired</th><th>Wastage</th><th>Lost</th><th>Found</th><th>Count / other correction</th></tr></thead><tbody><PaginatedRows key={search} rows={filteredItems} columns={14} renderRow={item=>{const f=flows.get(item.id);return <tr key={item.id}><td data-label="Item"><strong>{item.name}</strong></td><td data-label="Unit">{item.base_unit}</td><td data-label="On hand now"><strong>{Number(item.stock).toLocaleString(undefined,{maximumFractionDigits:3})}</strong></td><td data-label="Opening">{(f?.opening||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Received">{(f?.received||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Supplier return">{(f?.supplierReturns||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label={area==='Kitchen'?'Consumed':'Issued to counter'}>{((area==='Kitchen'?f?.consumed:f?.issued)||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label={area==='Kitchen'?'Consumption reversed':'Counter returns'}>{((area==='Kitchen'?f?.consumptionReversed:f?.returned)||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Damaged">{(f?.damaged||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Expired">{(f?.expired||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Wastage">{(f?.wastage||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Lost">{(f?.lost||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Found">{(f?.found||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Count / other correction">{(f?.corrections||0).toLocaleString(undefined,{maximumFractionDigits:3})}</td></tr>}} /></tbody></table></div>:<Empty title="No inventory items match" text="Choose another item filter or add inventory items to this branch."/>}</section>
    </>}

    {tab === 'movement' && <section className="card"><div className="section-heading"><div><h2>Stock movement detail</h2><p>Receipts, purchase returns, consumption corrections, damage, expiry, wastage, and count adjustments for the selected dates.</p></div></div>{filteredMovements.length?<div className="table-scroll"><table className="data-table compact-records searchable-records"><thead><tr><th>Date & time</th><th>Outlet / source</th><th>Item</th><th>Movement</th><th>Quantity change</th><th>Reference / reason</th></tr></thead><tbody><PaginatedRows key={search} rows={filteredMovements} columns={6} renderRow={row=><tr key={row.id}><td data-label="Date & time">{row.business_date}<small>{new Date(row.created_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST</small></td><td data-label="Outlet / source">{row.outlet_name||'Branch store'}</td><td data-label="Item">{row.item_name}</td><td data-label="Movement"><Badge status={row.movement_type}>{row.movement_type==='CUSTOMER_RETURN'?'Stock correction':row.movement_type}</Badge></td><td data-label="Quantity change">{Number(row.quantity_delta).toLocaleString(undefined,{maximumFractionDigits:3})} {row.base_unit}</td><td data-label="Reference / reason">{row.movement_type==='PURCHASE_RETURN'?`${row.return_number||'Supplier return'} · ${row.supplier_name||''} · ${row.purchase_order_number||''} · ${row.return_reference||''}`:row.reason||row.reference_type}</td></tr>} /></tbody></table></div>:<Empty title="No stock movements match" text="Choose another item filter or date range."/>}</section>}

    {tab === 'consumption' && <section className="card"><div className="section-heading"><div><h2>Consumption by outlet</h2><p>Manual consumption records for every outlet in this branch. Correct a mistaken quantity without deleting the audit history.</p></div></div>{editMessage&&<div className="notice success" role="status">{editMessage}</div>}{filteredConsumptions.length ? <div className="table-scroll"><table className="data-table compact-records searchable-records"><thead><tr><th>Business time</th><th>Outlet</th><th>POS item</th><th>Quantity</th><th>Ingredients deducted</th><th>Status</th>{can('INVENTORY_MANAGE') && <th>Action</th>}</tr></thead><tbody><PaginatedRows key={search} rows={filteredConsumptions} columns={can('INVENTORY_MANAGE') ? 7 : 6} renderRow={row => <tr key={row.id}><td data-label="Business time">{row.business_date}<small>{new Date(row.business_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST</small></td><td data-label="Outlet">{row.outlet_name}</td><td data-label="POS item"><strong>{row.menu_item_name}</strong>{row.note && <small>{row.note}</small>}</td><td data-label="Quantity">{row.menu_quantity}</td><td data-label="Ingredients deducted">{row.ingredients.map(item => `${item.item} ${item.quantity} ${item.unit}`).join(' · ')}</td><td data-label="Status"><Badge status={row.status}>{row.status}</Badge>{row.reversal_reason && <small>{row.reversal_reason}</small>}</td>{can('INVENTORY_MANAGE') && <td data-label="Action"><div className="inventory-row-actions">{row.status === 'POSTED'&&<><Button className="subtle" disabled={editAction.busy||undoAction.busy} onClick={()=>{setEditingConsumption(row);setEditQuantity(String(row.menu_quantity));setEditReason('');setEditMessage('');editAction.clear();}}><Pencil size={14}/>Edit</Button><Button className="subtle" disabled={undoAction.busy||editAction.busy} onClick={() => { const reason = window.prompt('Why are you undoing this consumption?'); if (reason && reason.trim().length >= 3) void undoAction.run(() => api.undoInventoryConsumption(row.id, reason.trim()), 'Consumption reversed and branch stock restored.').then(() => { consumptions.reload(); movements.reload(); stock.reload(); }); }}><RotateCcw size={15} />Undo</Button></>}</div></td>}</tr>} /></tbody></table></div> : <Empty title="No consumption matches" text="Choose another item filter or date range." />}</section>}

    {tab === 'purchases' && can('PURCHASE') && <section className="card"><div className="section-heading"><div><h2>Branch purchases</h2><p>Purchase orders and receipts for this branch. Open a purchase to review every item and its quantities.</p></div></div>{filteredOrders.length ? <div className="table-scroll"><table className="data-table compact-records searchable-records"><thead><tr><th>PO number</th><th>Supplier</th><th>Created</th><th>Status</th><th>Items</th><th>Details</th></tr></thead><tbody><PaginatedRows key={search} rows={filteredOrders} columns={6} renderRow={order => <tr key={order.id}><td data-label="PO number">{order.order_number}</td><td data-label="Supplier">{order.supplier_name}</td><td data-label="Created">{order.business_date}<small>{new Date(order.created_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} IST</small></td><td data-label="Status"><Badge status={order.status}>{order.status}</Badge></td><td data-label="Items">{order.lines.filter(line=>selectedItem==='ALL'||line.inventoryItemId===selectedItem).map(line => `${line.item}: ${line.received}/${line.ordered} ${line.unit}`).join(' · ')}</td><td data-label="Details"><Button className="subtle" onClick={()=>setViewingPurchase(order)}><Eye size={15}/>View</Button></td></tr>} /></tbody></table></div> : <Empty title="No purchases match" text="Choose another supplier or item filter." />}</section>}
    {viewingPurchase && <Modal title={`Purchase ${viewingPurchase.order_number}`} subtitle={`${viewingPurchase.supplier_name} · ${new Date(viewingPurchase.created_at).toLocaleString()}`} onClose={()=>setViewingPurchase(null)} wide>
      <div className="inventory-purchase-detail-summary"><div><small>Status</small><Badge status={viewingPurchase.status}>{viewingPurchase.status}</Badge></div><div><small>Supplier</small><strong>{viewingPurchase.supplier_name}</strong></div><div><small>Items</small><strong>{viewingPurchase.lines.length}</strong></div><div><small>Order value</small><strong>{viewingPurchase.lines.reduce((sum,line)=>sum+(Number(line.ordered)||0)*(Number(line.unitCost)||0),0).toLocaleString(undefined,{style:'currency',currency:'INR'})}</strong></div></div>
      {viewingPurchase.notes && <div className="notice info">{viewingPurchase.notes}</div>}
      <div className="table-scroll"><table className="data-table"><thead><tr><th>Item</th><th>Ordered</th><th>Received</th><th>Pending</th><th>Returned</th><th>Unit cost</th><th>Line total</th></tr></thead><tbody>{viewingPurchase.lines.map(line=><tr key={line.id}><td data-label="Item"><strong>{line.item}</strong><small>{line.unit}</small></td><td data-label="Ordered">{Number(line.ordered).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Received">{Number(line.received).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Pending">{Math.max(0,Number(line.ordered)-Number(line.received)).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Returned">{Number(line.returned).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td data-label="Unit cost">₹{Number(line.unitCost).toFixed(2)}</td><td data-label="Line total">₹{(Number(line.ordered)*Number(line.unitCost)).toFixed(2)}</td></tr>)}</tbody></table></div>
      <div className="inventory-actions"><Button className="subtle" onClick={()=>setViewingPurchase(null)}>Close</Button></div>
    </Modal>}
    {editingConsumption&&<Modal title="Correct consumption record" subtitle={`${editingConsumption.menu_item_name} · ${editingConsumption.outlet_name} · ${new Date(editingConsumption.business_at).toLocaleString()}`} onClose={()=>{if(!editAction.busy)setEditingConsumption(null);}}>
      <div className="notice info">Current ingredient record: {editingConsumption.ingredients.map(item=>`${item.item} ${item.quantity} ${item.unit}`).join(' · ')}. The correction restores the previous deduction and writes the corrected movement to the audit ledger.</div>
      <form onSubmit={event=>void submitConsumptionEdit(event)}><Field label="Correct menu quantity"><input type="number" min="1" max="100000" step="1" required value={editQuantity} onChange={event=>setEditQuantity(event.target.value)}/></Field><Field label="Why is this being corrected?"><input required minLength={3} maxLength={500} value={editReason} onChange={event=>setEditReason(event.target.value)} placeholder="Explain the mistake"/></Field>{editAction.feedback}<div className="inventory-actions"><Button type="button" className="subtle" disabled={editAction.busy} onClick={()=>setEditingConsumption(null)}>Cancel</Button><Button type="submit" busy={editAction.busy}><Save size={16}/>Save correction</Button></div></form>
    </Modal>}
    </>}
  </div>;
}
