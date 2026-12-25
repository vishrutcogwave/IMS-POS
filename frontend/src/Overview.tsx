import { ReturnToFilters } from './ScrollTabs';
import { SectionPicker } from './ResponsiveSections';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, Banknote, ChartNoAxesCombined, ChevronLeft, ChevronRight, Clock3, CreditCard, FileSpreadsheet, FileText, LayoutGrid, Plus, Printer, ReceiptText, RefreshCw, Search, Users } from 'lucide-react';
import { api } from './api';
import { reportTypes } from './types';
import type { Amount, Order, Outlet, PaymentModeTotal, ReportType, RestaurantTable } from './types';
import { Badge, Button, Modal, DateFilters, Empty, label, LoadError, Loading, number, PageHeader, Refresh, useAction, useDateRange, useLoad, useMoney, useWorkspace } from './ui';
import { downloadReportPdf } from './reportPdf';
import { downloadReportExcel } from './reportExcel';

export function DashboardPage() {
  const { session, branchId, branchName, allBranches, can, navigate, outlet } = useWorkspace(); const format = useMoney(); const [range, setRange] = useDateRange();
  const state = useLoad(() => api.dashboard(branchId, range), [branchId, range.from, range.to]);
  const data = state.data;
  const maxSales = Math.max(1, ...(data?.daily || []).map(d => number(d.total)));
  return <div className="page"><PageHeader eyebrow="THE BIG PICTURE" title={`Welcome in, ${session.user.name.split(' ')[0]}.`} description="A fresh view of your restaurant, from tables to takings." actions={<><Refresh onClick={state.reload} busy={state.loading} />{can('ORDER') && !allBranches && <Button onClick={() => navigate({ page: 'floor' })}><Plus size={17} />New order</Button>}</>} /><div className="overview-strip"><div><span className="tiny-dot" /><strong>{branchName}</strong><span className="muted">Settled receipts · {allBranches ? 'all accessible branches' : outlet?.timezone}</span></div><DateFilters value={range} onChange={setRange} /></div>{state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading ? <Loading /> : data && <><div className="stats-grid">{[{ title: 'Net sales', value: format(data.sales), Icon: Banknote, note: 'Across settled receipts', color: 'orange' }, { title: 'Bills settled', value: data.billCount, Icon: ReceiptText, note: 'Completed during this period', color: 'green' }, { title: 'Average bill', value: format(data.averageBill), Icon: ChartNoAxesCombined, note: 'Per settled receipt', color: 'blue' }, { title: 'Tables in service', value: data.activeTables, Icon: LayoutGrid, note: `${data.activeOrders} active orders right now`, color: 'purple' }].map(({ title, value, Icon, note, color }) => <section className="stat-card" key={title}><div className="stat-top"><span>{title}</span><span className={`stat-icon ${color}`}><Icon size={19} /></span></div><strong className="stat-value">{value}</strong><p>{note}</p></section>)}</div><div className="dashboard-grid"><section className="card sales-card"><div className="section-heading"><div><h2>Service, by the day</h2><p>Settled sales in the selected period</p></div><Badge>SALES</Badge></div>{data.subtotal !== undefined && <dl className="sales-breakdown">
  <div><dt>Gross sales</dt><dd>{format(data.subtotal)}</dd></div>
  <div><dt>Discounts</dt><dd>{format(data.discount)}</dd></div>
  <div><dt>Tax</dt><dd>{format(data.tax)}</dd></div>
  <div><dt>Net sales</dt><dd>{format(data.sales)}</dd></div>
</dl>}{data.daily.length ? <div className="sales-chart-scroll" tabIndex={0} aria-label="Daily sales chart"><div className="bar-chart" style={{ minWidth: data.daily.length * 72 }}>{data.daily.map(day => <div className="chart-column" key={day.date} title={`${day.date}: ${format(day.total)}`}><span className="chart-value">{format(day.total)}</span><div className="chart-track"><div className="chart-bar" style={{ height: `${Math.max(2, number(day.total) / maxSales * 100)}%` }} /></div><span>{day.date.slice(5)}</span></div>)}</div></div> : <Empty title="A new service awaits" text="Your daily sales will appear here when your first bill is settled." />}</section><section className="card"><div className="section-heading"><div><h2>How guests paid</h2><p>Confirmed payment allocations</p></div><CreditCard size={20} className="muted" /></div><PaymentModeChart payments={data.payments} methodLabels={outlet?.payment_method_labels} /><div className="insight-note"><Clock3 size={16} /><span>Only recorded confirmations are included. Card and UPI payments are confirmed externally.</span></div></section><section className="card"><div className="section-heading"><div><h2>Guest favourites</h2><p>Most ordered, by settled sales</p></div><span className="eyebrow">ON THE MENU</span></div>{data.topItems.length ? <div className="rank-list">{data.topItems.map((item, i) => <div key={`${item.name}-${i}`}><span className="rank">{String(i + 1).padStart(2, '0')}</span><span><strong>{item.name}</strong><small>{item.quantity} served</small></span><b>{format(item.total)}</b></div>)}</div> : <Empty title="Your favourites are still cooking" text="Menu insights appear after orders are paid." />}</section><section className="card"><div className="section-heading"><div><h2>Category & branch mix</h2><p>Sales across the selected hotel branches</p></div></div>{data.topCategories.length ? <div className="mix-list">{data.topCategories.map((c, i) => <div key={`${c.name}-${i}`}><div><span>{c.name}</span><strong>{format(c.total)}</strong></div><div className="meter"><span style={{ width: `${Math.min(100, number(c.total) / Math.max(1, number(data.sales)) * 100)}%` }} /></div></div>)}</div> : <p className="muted">No category sales in this period.</p>}<div className="section-divider" />{data.branches.length ? data.branches.map((b, i) => <div className="total-row" key={`${b.name}-${i}`}><span>{b.name}</span><strong>{format(b.total)}</strong></div>) : <p className="muted">No branch sales in this period.</p>}{can('REPORT') && <button className="text-button" onClick={() => navigate({ page: 'reports' })}>Explore detailed reports <ArrowRight size={16} /></button>}</section></div></>}</div>;
}

function useReportSearch() {
  const [input, setInput] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(input.trim()), 280);
    return () => window.clearTimeout(timer);
  }, [input]);
  return { input, setInput, term, clear: () => { setInput(''); setTerm(''); } };
}

function ResultSearch({ search, title = 'Search report results' }: { search: ReturnType<typeof useReportSearch>; title?: string }) {
  return <label className="field report-search-filter"><span>{title}</span>
    <input type="search" value={search.input} placeholder="Search all results…" onChange={event => search.setInput(event.target.value)} />
  </label>;
}

export function OwnerDashboardPage() {
  const { session, branchId, branchName, outlet } = useWorkspace();
  const [range, setRange] = useDateRange();
  const changes = useReportSearch();
  const audit = useLoad(() => api.report('bill-modifications', branchId, undefined, range, 0, 100, { search: changes.term }), [branchId, range.from, range.to, changes.term]);
  const moves = useLoad(() => api.report('item-transfers',branchId,undefined,range,0,20),[branchId,range.from,range.to]);
  const refresh = () => audit.reload();
  const format = useMoney();
  const grouped = new Map<string, Record<string, unknown>[]>();
  for (const row of audit.data?.rows ?? []) {
    const time = row.business_date ? String(row.business_date)+'T12:00:00' : String(row.created_at || '');
    const day = time ? new Date(time).toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) : 'Date unavailable';
    grouped.set(day, [...(grouped.get(day) || []), row]);
  }
  return <div className="page owner-dashboard-page">
    <PageHeader eyebrow="OWNER CONTROL" title="Owner Dashboard" description="Live service across your tables and a date-wise record of bill changes." />
    <div className="overview-strip"><div><span className="tiny-dot" /><strong>{branchName}</strong><span className="muted">Live floor · {outlet?.timezone || 'all accessible outlets'}</span></div><DateFilters value={range} onChange={setRange} /></div>
    <OwnerLiveFloor branchId={branchId} outlets={session.outlets} />
    <section className="card owner-audit" aria-labelledby="owner-transfers">
      <div className="owner-audit-heading"><h2 id="owner-transfers">Item transfers</h2><Badge>{moves.data?.totalElements ?? 0} LINES</Badge><Refresh onClick={moves.reload} busy={moves.loading}/></div>
      {moves.error ? <LoadError error={moves.error} retry={moves.reload}/> : moves.loading ? <Loading/> : !moves.data?.rows.length ?
        <p>No items transferred in this period.</p> : <div className="owner-audit-list">{moves.data.rows.map(row=>
          <article key={String(row.id)} style={{overflowWrap:'anywhere'}}>
            <strong>{String(row.from_table)} to {String(row.to_table)} / {String(row.quantity)} x {String(row.item)} {String(row.variant || '')}</strong>
            <p>{String(row.business_date)} / {String(row.staff_name || '')} / {String(row.reason)}</p>
          </article>)}</div>}
      {(moves.data?.totalElements || 0)>20 && <small>Latest 20 lines. See Reports / Item transfers for all entries.</small>}
    </section>
    <section className="card owner-audit" aria-labelledby="owner-audit-title">
      <div className="owner-audit-heading"><div><span className="eyebrow">AUDIT TRAIL</span><h2 id="owner-audit-title">Bill changes</h2><p>Who changed a bill, what changed, and the recorded reason.</p></div><Badge>{audit.data?.totalElements ?? 0} RECORDS</Badge><Refresh onClick={refresh} busy={audit.loading} /></div>
      <ResultSearch search={changes} title="Search bill changes" />
      {audit.error ? <LoadError error={audit.error} retry={audit.reload} /> : audit.loading && !audit.data ? <Loading /> : !audit.data?.rows.length ? <Empty title="No bill changes in this period" text="Discount, item, balance, and payment corrections will appear here when staff make them." /> : <div className="owner-audit-days">{[...grouped.entries()].map(([day, rows]) => <section className="owner-audit-day" key={day}><h3>{day}</h3><div className="owner-audit-list">{rows.map(row => <BillChangeRecord key={String(row.id)} row={row} format={format} />)}</div></section>)}{audit.data.totalElements > audit.data.rows.length && <p className="small-text muted">Showing the latest 100 changes in this date range. Narrow the dates to view older entries.</p>}</div>}
    </section>
  </div>;
}

function BillChangeRecord({ row, format }: { row: Record<string, unknown>; format: (value?: number | string | null) => string }) {
  const details = (row.details && typeof row.details === 'object' ? row.details : {}) as Record<string, unknown>;
  const before = (details.before && typeof details.before === 'object' ? details.before : {}) as Record<string, unknown>;
  const after = (details.after && typeof details.after === 'object' ? details.after : {}) as Record<string, unknown>;
  const action = String(row.action || 'BILL_MODIFY');
  const phase = String(details.phase || '');
  const billNumber = String(details.number || row.entity_id || 'Bill');
  const amountFields = ['subtotal', 'discount', 'tax', 'total', 'round_off_amount'];
  const amountChanges = amountFields.filter(key => before[key] !== undefined && after[key] !== undefined && Number(before[key]) !== Number(after[key]));
  const itemsChanged = before.items !== undefined && after.items !== undefined && JSON.stringify(before.items) !== JSON.stringify(after.items);
  const changeLabel = phase === 'SETTLEMENT_REPRINT' ? 'Unpaid bill adjusted and queued for reprint' :
    phase === 'EDIT_STARTED' ? 'Bill reopened for item edits' : action === 'BILL_PAYMENT_CORRECT' ? 'Payment method corrected' : itemsChanged ? 'Items or quantities changed' : amountChanges.length ? amountChanges.map(key => label(key)).join(', ') + ' changed' : 'Bill updated';
  const formatValue = (key: string, value: unknown) => key === 'service_charges' && Array.isArray(value)
    ? value.length ? value.map((charge, index) => <li key={index}>{charge.name}{charge.rate != null && ` (${charge.rate}%)`} · {format(charge.amount)}</li>) : <li>None</li>
    : key === 'items' ? Array.isArray(value) ? value.map((item, index) => {
    const line = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    return <li key={`${String(line.id || line.name || index)}-${index}`}>{String(line.name || line.item_name || line.menu_item_name || 'Item')} × {String(line.quantity ?? '—')}{line.variant ? ` · ${String(line.variant)}` : ''}</li>;
  }) : String(value) : ['subtotal', 'discount', 'tax', 'total', 'round_off_amount'].includes(key) ? format(String(value)) : String(value ?? '—');
  const time = String(row.created_at || '');
  return <article className="owner-audit-record"><div className="owner-audit-record-top"><div><strong>Bill #{billNumber}</strong><span className="owner-audit-change">{changeLabel}</span></div><time>{time ? new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—'}</time></div>
    <div className="owner-audit-meta"><span>{String(row.staff_name || 'Staff account unavailable')}</span>{Boolean(row.branch) && <span>{String(row.branch)}</span>}{Boolean(row.reason) && <span>Reason: {String(row.reason)}</span>}</div>
    {(Object.keys(before).length > 0 || Object.keys(after).length > 0) && <details className="owner-audit-details"><summary>View before and after</summary><div className="owner-audit-snapshots">{Object.keys(before).length > 0 && <div><strong>Before</strong><dl>{Object.entries(before).map(([key, value]) => <div key={key}><dt>{label(key)}</dt><dd>{Array.isArray(value) ? <ul>{formatValue(key, value)}</ul> : formatValue(key, value)}</dd></div>)}</dl></div>}{Object.keys(after).length > 0 && <div><strong>After</strong><dl>{Object.entries(after).map(([key, value]) => <div key={key}><dt>{label(key)}</dt><dd>{Array.isArray(value) ? <ul>{formatValue(key, value)}</ul> : formatValue(key, value)}</dd></div>)}</dl></div>}</div></details>}
  </article>;
}

function OwnerLiveFloor({ branchId, outlets }: { branchId: string; outlets: Outlet[] }) {
  const format = useMoney();
  const accessibleOutlets = outlets.filter(outlet => branchId === 'ALL' || outlet.branch_id === branchId);
  const [liveOnly, setLiveOnly] = useState(false);
  const [liveSection, setLiveSection] = useState('');
  useEffect(() => setLiveSection(''), [branchId]);
  const outletKey = accessibleOutlets.map(outlet => outlet.id).sort().join(',');
  const state = useLoad(async () => Promise.all(accessibleOutlets.map(async outlet => {
    const [catalog, orders] = await Promise.all([api.catalog(outlet.id), api.orders(outlet.id)]);
    return { outlet, tables: catalog.tables, orders };
  })), [outletKey]);

  useEffect(() => {
    if (state.loading) return;
    const refreshVisible = () => { if (document.visibilityState === 'visible') state.reload(); };
    const timer = window.setInterval(refreshVisible, 5000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [state.loading, state.reload]);

  const snapshots = state.data || [];
  const activeTableCount = snapshots.reduce((count, snapshot) => count + snapshot.tables.filter(table => (table.active_order_count || 0) > 0).length, 0);
  const activeOrderCount = snapshots.reduce((count, snapshot) => count + snapshot.orders.length, 0);
  const awaitingKotCount = snapshots.reduce((count, snapshot) => count + snapshot.orders.reduce((sum, order) => sum + (order.items || []).reduce((itemSum, item) => itemSum + Math.max(0, Number(item.quantity) - Number(item.sent_quantity || 0) - Number(item.cancelled_quantity || 0)), 0), 0), 0);
  const unpaidBillCount = snapshots.reduce((count, snapshot) => count + snapshot.tables.reduce((sum, table) => sum + (table.pending_bills || []).filter(bill => bill.status === 'OPEN' || Number(bill.balance_due) > 0.005).length, 0), 0);

  return <section className="card owner-live-floor" aria-labelledby="owner-live-floor-title">
    <div className="owner-live-heading">
      <div><span className="eyebrow">OWNER MONITOR</span><h2 id="owner-live-floor-title">Live floor</h2><p>Current service across your accessible outlets. Refreshes every 5 seconds.</p></div>
      <button type="button" className="button subtle" onClick={state.reload} disabled={state.loading} aria-label="Refresh live floor"><RefreshCw size={16} className={state.loading ? 'spin' : ''} />Refresh</button>
    </div>
    {state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading && !state.data ? <Loading /> : !accessibleOutlets.length ? <Empty title="No outlets in this branch" text="Choose a branch with a service outlet to view its tables." /> : <>
      <div className="owner-live-stats" aria-label="Live service summary">
        <div><span>Tables in service</span><strong>{activeTableCount}</strong></div>
        <div><span>Open orders</span><strong>{activeOrderCount}</strong></div>
        <div><span>Items awaiting KOT</span><strong>{awaitingKotCount}</strong></div>
        <div><span>Unpaid bills</span><strong>{unpaidBillCount}</strong></div>
      </div>
      <div className="review-filter-bar"><label className="field"><span>Section</span><select value={liveSection} onChange={event => setLiveSection(event.target.value)}><option value="">All sections</option>{[...new Set(snapshots.flatMap(snapshot => snapshot.tables.map(table => table.section?.trim() || 'Tables')))].map(section => <option key={section}>{section}</option>)}</select></label><label className="check-field"><input type="checkbox" checked={liveOnly} onChange={event => setLiveOnly(event.target.checked)} /> Show tables in service only</label><a className="text-button" href="#owner-audit-title">Jump to bill changes ↓</a></div>
      <div className="floor-summary" aria-label="Table map color guide">{(['available','occupied','billed'] as const).map(status => <div key={status}><span className={`status-dot ${status}`} />{status}</div>)}</div>
      {snapshots.map(({ outlet, tables, orders }) => {
        const ordersByTable = new Map<string, Order[]>();
        for (const order of orders) if (order.table_id) ordersByTable.set(order.table_id, [...(ordersByTable.get(order.table_id) || []), order]);
        const sections = new Map<string, RestaurantTable[]>();
        for (const table of [...tables].sort((a, b) => (a.section_order ?? 0) - (b.section_order ?? 0) || (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name, undefined, { numeric: true }))) {
          if (liveOnly && !ordersByTable.has(table.id) && !(table.pending_bills || []).some(b => b.status === 'OPEN' || Number(b.balance_due) > 0.005)) continue;
          const section = table.section?.trim() || 'Tables';
          sections.set(section, [...(sections.get(section) || []), table]);
        }
        return <div className="owner-live-outlet" key={outlet.id}>
          <div className="owner-live-outlet-title"><div><h3>{outlet.name}</h3><span>{outlet.branch_name || 'Branch'} · {tables.length} tables</span></div><span className="owner-live-live"><i />Live</span></div>
          {tables.length ? [...sections.entries()].filter(([section]) => !liveSection || section === liveSection).map(([section, sectionTables]) => <details open className="owner-live-section" key={`${outlet.id}-${section}`}>
            <summary>{section} · {sectionTables.length} tables</summary>
            <div className="owner-live-grid">{sectionTables.map(table => {
              const tableOrders = ordersByTable.get(table.id) || [];
              const pendingBills = (table.pending_bills || []).filter(bill => bill.status === 'OPEN' || Number(bill.balance_due) > 0.005);
              const active = tableOrders.length > 0;
              const colorStatus = tableColorStatus(table);
              return <article className={`owner-live-table table-state-${colorStatus}${active ? ' active' : ''}`} key={table.id}>
                <div className="owner-live-table-heading"><div><span className={`owner-live-dot ${colorStatus}`} /><strong>{table.name}</strong></div><span className={`owner-live-state ${colorStatus}`}>{colorStatus === 'billed' ? 'Billed · Awaiting payment' : active ? 'Occupied' : 'Available'}</span></div>
                {active ? <div className="owner-live-orders">{tableOrders.map(order => {
                  const waiting = (order.items || []).reduce((sum, item) => sum + Math.max(0, Number(item.quantity) - Number(item.sent_quantity || 0) - Number(item.cancelled_quantity || 0)), 0);
                  return <div className="owner-live-order" key={order.id}>
                    <div className="owner-live-order-meta"><strong>#{order.order_number}</strong><span>{order.waiter_name || 'Waiter not assigned'} · {order.covers} covers</span></div>
                    <div className="owner-live-order-status"><Badge status={order.status}>{label(order.status)}</Badge>{waiting > 0 && <span className="owner-live-kot-pending">{waiting} awaiting KOT</span>}</div>
                    <ul>{(order.items || []).map(item => {
                      const cancelled = Number(item.cancelled_quantity || 0);
                      const sent = Math.max(0, Number(item.sent_quantity || 0));
                      const waitingQuantity = Math.max(0, Number(item.quantity) - sent - cancelled);
                      const itemName = item.name || item.item_name || 'Menu item';
                      return <li key={item.id}><span><strong>{itemName}</strong>{item.variant && <small>{item.variant}</small>}</span><span className="owner-live-quantity">× {item.quantity}{cancelled > 0 && <small className="cancelled"> · {cancelled} cancelled</small>}</span>{waitingQuantity > 0 && <small className="owner-live-item-state pending">{waitingQuantity} not sent</small>}{sent > 0 && <small className="owner-live-item-state sent">{sent} sent to kitchen</small>}</li>;
                    })}</ul>
                  </div>;
                })}</div> : <p className="owner-live-empty">Ready for guests</p>}
                {pendingBills.length > 0 && <div className="owner-live-bills"><strong><ReceiptText size={14} /> Awaiting payment</strong>{pendingBills.map(bill => <div key={bill.id}><span>#{bill.bill_number}</span><b>{format(bill.balance_due)}</b></div>)}</div>}
              </article>;
            })}</div>
          </details>) : <Empty title="No tables configured" text="Add tables to this outlet to see its live floor." />}
        </div>;
      })}
      <p className="owner-live-footnote"><Clock3 size={14} />Live floor is view-only. Order and bill changes remain in their usual workspace screens.</p>
    </>}
  </section>;
}

const tableColorStatus = (table: RestaurantTable) =>
  (table.pending_bills || []).some(bill => bill.status === 'OPEN' || Number(bill.balance_due) > 0.005) || table.order_status === 'BILL_PENDING'
    ? 'billed' : table.active_order_id ? 'occupied' : 'available';

export function TablesPage() {
  const { session, branchId, branchName, selectOutlet, navigate, can } = useWorkspace(); const format = useMoney();
  const branchOutlets = branchId === 'ALL'
    ? session.outlets
    : session.outlets.filter(outlet => outlet.branch_id === branchId);
  const [activeOutletId, setActiveOutletId] = useState<string>('ALL');
  const outletKey = branchOutlets.map(outlet => outlet.id).join(',');
  const state = useLoad(() => Promise.all(branchOutlets.map(async outlet => ({ outlet, catalog: await api.catalog(outlet.id) }))), [branchId, outletKey]);
  const [search, setSearch] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  useEffect(() => { setSectionFilter(''); setActiveOutletId('ALL'); }, [branchId]);
  const outletTables = (state.data ?? []).map(({ outlet, catalog }) => ({
    outlet,
    tables: catalog.tables.filter(table => `${table.name} ${table.section || ''}`.toLowerCase().includes(search.toLowerCase()) && (!sectionFilter || (table.section?.trim() || 'Tables') === sectionFilter) && (statusFilter === 'ALL' || tableColorStatus(table) === statusFilter)),
  }));
  const allTables = outletTables.flatMap(group => group.tables);
  const { loading, reload } = state;
  useEffect(() => {
    if (loading) return;
    const refreshVisible = () => { if (document.visibilityState === 'visible') reload(); };
    const timer = window.setInterval(refreshVisible, 5000);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [loading, reload]);

  const displayedGroups = outletTables.filter(group => activeOutletId === 'ALL' || group.outlet.id === activeOutletId);
  const displayedTables = displayedGroups.flatMap(group => group.tables);
  const renderTable = (table: RestaurantTable, outletId: string) => {
    const runningOrders = table.active_order_count ?? (table.active_order_id ? 1 : 0);
    const resume = () => { selectOutlet(outletId); navigate({ page: 'pos', ...(table.active_order_id ? { orderId: table.active_order_id } : { tableId: table.id }) }); };
    const pendingBills = (table.pending_bills || []).filter(bill => bill.status === 'OPEN' || Number(bill.balance_due) > 0.005);
    const colorStatus = tableColorStatus(table);
    return <article key={table.id} className={`floor-table ${runningOrders ? 'in-service' : ''} table-state-${colorStatus}`}>
      <button type="button" className="floor-table-main" onClick={resume} aria-label={runningOrders ? `Resume latest order at ${table.name}` : `Seat guests at ${table.name}`}>
        <div className="table-card-top"><span className={`status-dot ${colorStatus}`} /><strong>{colorStatus === 'billed' ? 'Billed · Awaiting payment' : colorStatus === 'occupied' ? 'Occupied' : 'Available'}</strong></div>
        <div className="table-diagram" aria-hidden="true"><span className="seat top" /><span className="seat left" /><span className="table-surface" /><span className="seat right" /><span className="seat bottom" /></div>
        <strong className="table-name">{table.name}</strong>
        <div className="table-card-bottom"><span><Users size={14} /> {table.seats} seats</span><Badge status={runningOrders ? table.order_status || 'OPEN' : 'AVAILABLE'}>{runningOrders > 0 ? `${runningOrders} ${runningOrders === 1 ? 'order' : 'orders'} running` : undefined}</Badge></div>
      </button>
      <div className="floor-table-actions"><button className="table-action" onClick={resume}>{runningOrders ? table.order_status === 'BILL_PENDING' ? 'Resume latest · settle bill' : `Resume order${runningOrders > 1 ? ` · ${runningOrders} existing` : ''}` : 'Seat your guests'} <ArrowRight size={15} /></button></div>
      {pendingBills.length > 0 && <div className="floor-pending-bills" aria-label={`Unpaid bills at ${table.name}`}><span className="floor-pending-heading">Awaiting payment</span><div>{pendingBills.map(bill => <button key={bill.id} type="button" className="floor-bill-chip" disabled={!can('BILL')} onClick={() => { selectOutlet(outletId); navigate({ page: 'bills', billId: bill.id, settleBill: true }); }} aria-label={`Settle bill ${bill.bill_number} for ${format(bill.balance_due)}`}>#{bill.bill_number}<strong>{format(bill.balance_due)}</strong></button>)}</div></div>}
    </article>;
  };
  const sectionGroups = (tables: RestaurantTable[]) => {
    const sections = new Map<string, RestaurantTable[]>();
    tables.forEach(table => {
      const section = table.section?.trim() || 'Tables';
      sections.set(section, [...(sections.get(section) || []), table]);
    });
    return [...sections.entries()]
      .sort(([left, leftTables], [right, rightTables]) =>
        (leftTables[0]?.section_order ?? Number.MAX_SAFE_INTEGER) - (rightTables[0]?.section_order ?? Number.MAX_SAFE_INTEGER) ||
        left.localeCompare(right, undefined, { sensitivity: 'base' }))
      .map(([section, sectionTables]) => ({ section, tables: sectionTables }));
  };

  return <div className="page"><PageHeader title="Tables" description={`Outlets and tables in ${branchName}.`} actions={<Refresh onClick={state.reload} busy={state.loading} />} />
    {!branchOutlets.length && !state.loading && !state.error ? <Empty title="No outlets in this branch" text="This branch has no service outlets assigned to your login. Ask the owner to add an outlet or update your outlet access in Masters." action={can('SETTINGS') ? <Button onClick={() => navigate({ page: 'settings' })}>Open Masters <ArrowRight size={17} /></Button> : undefined} /> : <>
      <div className="floor-summary" aria-label="Table map color guide">{(['available','occupied','billed'] as const).map(status => <div key={status}><span className={`status-dot ${status}`} /><strong>{displayedTables.filter(table => tableColorStatus(table) === status).length}</strong> {status}</div>)}<div><Users size={16} /><strong>{displayedTables.reduce((sum, table) => sum + table.seats, 0)}</strong> configured seats</div></div>
      <div className="toolbar review-filter-bar"><div className="search-box"><Search size={17} /><input aria-label="Find a table" placeholder="Find a table…" value={search} onChange={event => setSearch(event.target.value)} /></div><label className="field"><span>Section</span><select value={sectionFilter} onChange={event => setSectionFilter(event.target.value)}><option value="">All sections</option>{[...new Set((state.data || []).flatMap(group => group.catalog.tables.map(table => table.section?.trim() || 'Tables')))].map(section => <option key={section}>{section}</option>)}</select></label><label className="field"><span>Table status</span><select value={statusFilter} onChange={event => setStatusFilter(event.target.value)}><option value="ALL">All statuses</option><option value="available">Available</option><option value="occupied">Occupied</option><option value="billed">Billed</option></select></label></div>
      {branchOutlets.length > 1 && <div className="tabs floor-outlet-tabs" aria-label="Filter by outlet">
        <button type="button" className={activeOutletId === 'ALL' ? 'active' : ''} onClick={() => setActiveOutletId('ALL')}>
          All outlets <span>{allTables.length}</span>
        </button>
        {branchOutlets.map(outlet => {
          const count = outletTables.find(group => group.outlet.id === outlet.id)?.tables.length ?? 0;
          return <button key={outlet.id} type="button" className={activeOutletId === outlet.id ? 'active' : ''} onClick={() => setActiveOutletId(outlet.id)}>
            {outlet.name} {branchId === 'ALL' && outlet.branch_name ? `(${outlet.branch_name})` : ''} <span>{count}</span>
          </button>;
        })}
      </div>}
      {state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading && !state.data ? <Loading text="Loading outlets and tables…" /> : displayedGroups.map(({ outlet, tables }) => <section className="branch-floor-outlet" key={outlet.id}><div className="section-heading"><div><h2>{outlet.name} {branchId === 'ALL' && outlet.branch_name ? <small className="muted"> · {outlet.branch_name}</small> : null}</h2><p>{tables.length} {tables.length === 1 ? 'table' : 'tables'} · {outlet.service_modes?.map(label).join(' · ') || 'Service outlet'}</p></div></div>{tables.length ? sectionGroups(tables).map(({ section, tables: sectionTables }) => <section className="floor-section-group" key={section} aria-label={`${section} section`}><div className="floor-section-heading"><h3>{section}</h3><span>{sectionTables.length} {sectionTables.length === 1 ? 'table' : 'tables'}</span></div><div className="table-grid">{sectionTables.map(table => renderTable(table, outlet.id))}</div></section>) : <p className="muted branch-floor-empty">{search || sectionFilter || statusFilter !== 'ALL' ? 'No table in this outlet matches your search.' : 'No tables configured for this outlet yet.'}</p>}</section>)}
      {!state.loading && !state.error && branchOutlets.length > 0 && displayedTables.length === 0 && search && <Empty title="No matching tables" text="Try a table name or section." />}
    </>}
  </div>;
}

const paymentNames: Record<string, string> = { CASH: 'Cash', CARD: 'Card', UPI: 'UPI' };
const moneyColumns = new Set(['collected', 'redeemed', 'balance', 'amount', 'average_bill', 'subtotal', 'discount', 'sale', 'tax', 'cgst', 'sgst', 'taxable', 'total', 'before_rounding', 'rounding', 'round_off', 'grand', 'unit_price', 'unitPrice', 'cashTendered', 'change', 'subtotal_before_nc', 'tax_before_nc', 'total_value_before_nc']);
const hiddenReportField = (key: string) => key === 'id' || /(?:_id|_ids|Id|Ids|Job)$/.test(key);
const reportLabel = (type: ReportType) =>
  type === 'branch-sales' ? 'Branch sales' : type === 'outlet-sales' ? 'Outlet sales' : type === 'chance-sheet' ? 'Cash Sheet' : type === 'round-off' ? 'Round-off report' : type === 'service-charges' ? 'Service charges' :
    type === 'nc-kots' ? 'NC KOTs by department' : type === 'nc-department-totals' ? 'NC bills by department' : type === 'kot-cancellations' ? 'KOT voids and cancellations' :
    type === 'cover-charges' ? 'Cover Charges' : type === 'payment-details' ? 'Payment Details' : type === 'table-bills' ? 'Table-wise bills' : type === 'open-bills' ? 'Open Bill Report' : ['open-bills','bill-reprints'].includes(type) ? 'All bills' : label(type);

function PaymentModeChart({ payments, methodLabels }: { payments: PaymentModeTotal[]; methodLabels?: Record<string,string> }) {
  const format = useMoney();
  const total = payments.reduce((sum, row) => sum + Math.round(number(row.total) * 100), 0);
  const rows = [...new Set([...Object.keys(paymentNames), ...payments.map(row => row.method)])].map(method => {
    const entry = payments.find(row => row.method === method);
    const amount = number(entry?.total);
    return { method, amount, count: entry?.payment_count ?? 0, share: total ? amount * 10000 / total : 0 };
  });
  const shades = ['#8e4325', '#214d46', '#ad732e'];
  return <div className="payment-mode-chart">
    <div className="payment-chart-total"><span>Total collected</span><strong>{format(total / 100)}</strong></div>
    {total > 0 && <div className="payment-mode-track" aria-hidden="true">
      {rows.filter(row => row.share > 0).map(row => <span key={row.method}
        style={{ width: row.share + '%', background: shades[rows.indexOf(row) % shades.length] }} />)}
    </div>}
    {payments.length > 0 ? <ul className="payment-mode-legend">{rows.map((row, index) => <li key={row.method}>
      <span className="payment-mode-swatch" style={{ background: shades[index % shades.length] }} aria-hidden="true" />
      <span><strong>{paymentNames[row.method] ?? methodLabels?.[row.method] ?? label(row.method)}</strong><small>{row.count} {row.count === 1 ? 'payment' : 'payments'}</small></span>
      <span className="payment-mode-value"><strong>{format(row.amount)}</strong><small>{row.share ? row.share.toFixed(1) : '0'}%</small></span>
    </li>)}</ul> : <p className="muted">No payments in this date range.</p>}
  </div>;
}

function ReportValue({ field, value, timezone }: { field: string; value: unknown; timezone?: string }) {
  const format = useMoney(); const { outlet } = useWorkspace();
  return <>{reportValue(field, value, timezone, format, outlet?.payment_method_labels)}</>;
}

function groupedReportItems(values: unknown[]): unknown[] {
  const rows: unknown[] = [];
  const groups = new Map<string, Record<string, unknown>>();
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      rows.push(value);
      continue;
    }
    const item = value as Record<string, unknown>;
    const quantity = typeof item.quantity === 'number' || typeof item.quantity === 'string' ? Number(item.quantity) : NaN;
    if (typeof item.name !== 'string' || !Number.isFinite(quantity) || quantity <= 0) {
      rows.push(value);
      continue;
    }
    const modifiers = Array.isArray(item.modifiers) ? item.modifiers.map(modifier => JSON.stringify(modifier)).sort() : [];
    const key = JSON.stringify([item.menu_item_id ?? item.menuItemId, item.name, item.variant || '', item.notes || '',
      modifiers, item.unit_price ?? item.unitPrice, item.tax_rate ?? item.taxRate, !!item.non_chargeable]);
    const existing = groups.get(key);
    if (existing) {
      existing.quantity = Number(existing.quantity) + quantity;
    } else {
      const row = { ...item, quantity };
      groups.set(key,row);
      rows.push(row);
    }
  }
  return rows;
}
function reportValue(field: string, value: unknown, timezone: string | undefined, format: ReturnType<typeof useMoney>, methodLabels?: Record<string,string>): ReactNode {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string' && ['items', 'modifiers', 'details'].includes(field) && /^[{\[]/.test(value.trimStart())) {
    try { value = JSON.parse(value); } catch { return String(value); }
  }
  if (Array.isArray(value)) {
    if (!value.length) return '—';
    const entries = field === 'items' ? groupedReportItems(value) : value;
    return <ul className="report-cell-list">{entries.map((part, index) => <li key={index}>{reportValue(field, part, timezone, format, methodLabels)}</li>)}</ul>;
  }
  if (value && typeof value === 'object') {
    const entry = value as Record<string, unknown>;
    if (typeof entry.name === 'string') {
      return <div className="report-item-detail">
        <strong>{typeof entry.quantity === 'number' ? entry.quantity + ' × ' : ''}{entry.name}</strong>
        {entry.amount !== null && entry.amount !== undefined && <small>{format(entry.amount as Amount)}</small>}
        {typeof entry.variant === 'string' && entry.variant && <small>{entry.variant}</small>}
        {Array.isArray(entry.modifiers) && entry.modifiers.length > 0 && reportValue('modifiers', entry.modifiers, timezone, format, methodLabels)}
        {typeof entry.notes === 'string' && entry.notes && <small>{entry.notes}</small>}
      </div>;
    }
    const fields = Object.entries(entry).filter(([key, detail]) => !hiddenReportField(key) && detail !== null && detail !== undefined && detail !== '');
    return fields.length ? <dl className="report-cell-details">{fields.map(([key, detail]) => <div key={key}>
      <dt>{label(key.replace(/([a-z])([A-Z])/g, '$1 $2'))}</dt><dd>{reportValue(key, detail, timezone, format, methodLabels)}</dd>
    </div>)}</dl> : '—';
  }
  if (moneyColumns.has(field) && (typeof value === 'number' || typeof value === 'string') && Number.isFinite(Number(value))) return format(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') {
    if (field === 'method') return paymentNames[value] ?? methodLabels?.[value] ?? label(value);
    if (field === 'status') return <Badge status={value} />;
    if (field === 'action' || field === 'entity_type' || field === 'service_mode') return label(value);
    if (field.endsWith('_at') && !Number.isNaN(Date.parse(value)))
      return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone }).format(new Date(value));
  }
  return String(value);
}
export function ReportsPage() {
  const { session, branchId, branchName, outlet, can } = useWorkspace();
  const visibleReports = reportTypes.filter(t => t !== 'cover-charges' || session.tenant.cover_charges_enabled);
  const [reportQuery, setReportQuery] = useState('');
  const [type, setType] = useState<ReportType>('chance-sheet');
  const [range, setRange] = useDateRange(); const [page, setPage] = useState(0); const [outletFilter, setOutletFilter] = useState('ALL');
  const [tableId, setTableId] = useState(''); const [fromTime, setFromTime] = useState('00:00'); const [toTime, setToTime] = useState('23:59');
  const results = useReportSearch();
  const billSearch = results.term;
  const [detail, setDetail] = useState<{ title: string; field: string; value: unknown }>();
  useEffect(() => { setPage(0); }, [billSearch]);
  const [departmentFilter, setDepartmentFilter] = useState('');
  useEffect(() => { setOutletFilter('ALL'); setTableId(''); setPage(0); }, [branchId]);
  useEffect(() => { setTableId(''); setPage(0); }, [outletFilter]);
  const availableOutlets = session.outlets.filter(item => branchId === 'ALL' || item.branch_id === branchId);
  const reportOutletId = outletFilter === 'ALL' ? undefined : outletFilter;
  const selectedOutlet = availableOutlets.find(item => item.id === outletFilter);
  const scopeName = selectedOutlet?.name ?? branchName;
  const tablesState = useLoad(() => type === 'table-bills' ? api.tableBillTables(branchId, reportOutletId) : Promise.resolve([]), [type, branchId, reportOutletId]);
  const tableOptions = tablesState.data ?? [];
  const selectedTable = tableOptions.find(item => item.table_id === tableId);
  const state = useLoad(() => type === 'table-bills'
    ? tableId ? api.tableBills(branchId, reportOutletId, tableId, range, fromTime, toTime, page, 25, billSearch) : Promise.resolve({ rows: [], totalElements: 0, page, size: 25, totals: { row_count: 0 } })
    : api.report(type, branchId, reportOutletId, range, page, 25, { search: billSearch, department: type === 'nc-department-totals' ? departmentFilter : undefined }),
    [type, branchId, reportOutletId, range.from, range.to, page, tableId, fromTime, toTime, billSearch, departmentFilter]);
  const action = useAction(); const data = state.data;

  const rows = data?.rows ?? [];
  const chanceMethods = type === 'chance-sheet' ? [...new Set((data?.paymentSummary ?? []).map(row => String(row.method ?? '')).filter(method => method && method !== 'Bill Pending'))] : [];
  const displayRows = type === 'chance-sheet' ? rows.map(row => {
    const modes = row.payment_modes && typeof row.payment_modes === 'object' ? row.payment_modes as Record<string, unknown> : {};
    return { ...row, ...Object.fromEntries(chanceMethods.map(method => [method, modes[method] ?? 0])) };
  }) : rows;
  const columns = type === 'chance-sheet'
    ? ['outlet','bill_number','date','time','sale','tax','cgst','sgst','total','rounding','grand',...chanceMethods,'status']
    : type === 'table-bills'
      ? ['bill_number','status','bill_created','order_number','table_section','table_name','items','subtotal','discount','extra_charges','tax','round_off','total','payments']
      : [...new Set(rows.flatMap(row => Object.keys(row)))].filter(key => !hiddenReportField(key) && !(['open-bills','bill-reprints'].includes(type) && key === 'created_at' && rows.some(row => row.bill_created)));
  const reportColumns = ['open-bills','bill-reprints'].includes(type) ? [...columns, 'print_action'] : columns;
  const columnTitle = (key: string) => {
    if (key === 'print_action') return 'Action';
    if (key === 'extra_charges') return 'Service charges';
    if (key === 'subtotal' && columns.includes('extra_charges')) return 'Subtotal incl. charges';
    return label(key);
  };
  const printBillFromReport = (row: Record<string, unknown>) => {
    const reason = window.prompt(String(row.status) === 'PAID' ? 'Reason for receipt reprint:' : 'Reason for unpaid bill preview:');
    if (reason === null) return;
    if (reason.trim().length < 3) { window.alert('Enter a reason of at least 3 characters.'); return; }
    void action.run(async () => {
      if (String(row.status) === 'PAID') await api.reprintBill(String(row.id), reason.trim());
      else await api.printBillPreview(String(row.id), reason.trim());
      state.reload();
    }, String(row.status) === 'PAID' ? 'Receipt reprint queued.' : 'Unpaid bill preview queued.');
  };
  const loadAll = async () => {
    const first = type === 'table-bills'
      ? tableId ? await api.tableBills(branchId, reportOutletId, tableId, range, fromTime, toTime, 0, 200, billSearch) : { rows: [], totalElements: 0, page: 0, size: 200, totals: { row_count: 0 } }
      : await api.report(type, branchId, reportOutletId, range, 0, 200, { search: billSearch, department: type === 'nc-department-totals' ? departmentFilter : undefined });
    if (first.totalElements > 10000) throw new Error('This report is over the 10,000-row export limit. Narrow the date range and try again.');
    const allRows = [...first.rows];
    for (let currentPage = 1; currentPage * first.size < first.totalElements; currentPage++) {
      const next = type === 'table-bills'
        ? await api.tableBills(branchId, reportOutletId, tableId, range, fromTime, toTime, currentPage, first.size, billSearch)
        : await api.report(type, branchId, reportOutletId, range, currentPage, first.size, { search: billSearch, department: type === 'nc-department-totals' ? departmentFilter : undefined });
      allRows.push(...next.rows);
    }
    return { ...first, rows: allRows };
  };
  const exportAction = (format: 'pdf' | 'excel') => void action.run(async () => {
    const full = await loadAll();
    const allMethods = type === 'chance-sheet' ? [...new Set((full.paymentSummary ?? []).map(row => String(row.method ?? '')).filter(method => method && method !== 'Bill Pending'))] : [];
    const fullRows = type === 'chance-sheet' ? full.rows.map(row => {
      const modes = row.payment_modes && typeof row.payment_modes === 'object' ? row.payment_modes as Record<string, unknown> : {};
      return { ...row, ...Object.fromEntries(allMethods.map(method => [method, modes[method] ?? 0])) };
    }) : type === 'cover-charges' ? full.rows.map(row => {
      const stamp = (value: unknown) => value ? new Intl.DateTimeFormat('en-IN', {
        dateStyle: 'medium', timeStyle: 'short', timeZone: selectedOutlet?.timezone ?? outlet?.timezone
      }).format(new Date(String(value))) : '';
      const history = Array.isArray(row.bill_history) ? row.bill_history.map(entry =>
        `${entry.bill_number} · ₹${Number(entry.amount).toFixed(2)} · ${stamp(entry.applied_at)}` +
        (entry.reversed_at ? ' · Reversed ' + stamp(entry.reversed_at) : '')).join('\n') : '';
      return { ...row, issued_at: stamp(row.issued_at), expires_at: stamp(row.expires_at), bill_history: history };
    }) : full.rows;
    const exportColumns = type === 'chance-sheet'
      ? ['outlet','bill_number','date','time','sale','tax','cgst','sgst','total','rounding','grand',...allMethods,'status']
      : type === 'table-bills' ? columns : [...new Set(fullRows.flatMap(row => Object.keys(row)))].filter(key => !hiddenReportField(key) && !(['open-bills','bill-reprints'].includes(type) && key === 'created_at' && fullRows.some(row => row.bill_created)));
    const title = reportLabel(type);
    const exportRange = type === 'table-bills' ? `${range.from} ${fromTime} — ${range.to} ${toTime}` : `${range.from} — ${range.to}`;
    const exportScope = type === 'table-bills' && selectedTable ? `${scopeName} · ${selectedTable.table_section} ${selectedTable.table_name}` : scopeName;
    if (format === 'pdf') await downloadReportPdf({ title, scope: exportScope, range: exportRange, rows: fullRows,
      columns: exportColumns, totals: full.totals, chanceSheet: type === 'chance-sheet', outletSummary: full.outletSummary, paymentSummary: full.paymentSummary });
    else await downloadReportExcel({ title, scope: exportScope, from: type === 'table-bills' ? `${range.from} ${fromTime}` : range.from, to: type === 'table-bills' ? `${range.to} ${toTime}` : range.to, rows: fullRows, columns: exportColumns,
      totals: full.totals, chanceSheet: type === 'chance-sheet', outletSummary: full.outletSummary, paymentSummary: full.paymentSummary });
  }, `${format === 'pdf' ? 'PDF' : 'Excel'} report downloaded for ${scopeName}.`);
  const outletSummaryColumns = ['name','bill_count','sale','tax','cgst','sgst','grand'];
  return <div className="page report-page"><PageHeader eyebrow="KNOW YOUR RESTAURANT" title="Reports" description="Outlet-level sales and audit reports, with printable exports for your records." actions={<div className="report-download-actions"><Button className="secondary" onClick={() => exportAction('pdf')} busy={action.busy} disabled={action.blocked || results.input.trim() !== billSearch || (type === 'table-bills' && !tableId)}><FileText size={16} />Download PDF</Button><Button onClick={() => exportAction('excel')} busy={action.busy} disabled={action.blocked || results.input.trim() !== billSearch || (type === 'table-bills' && !tableId)}><FileSpreadsheet size={16} />Download Excel</Button></div>} />
    {detail && <Modal title={detail.title} onClose={() => setDetail(undefined)} wide>
        <div className="report-expanded"><ReportValue field={detail.field} value={detail.value} timezone={outlet?.timezone} /></div>
      </Modal>}
    <div className="report-page-body">
      <div className="search-box report-type-search"><Search size={16} /><input type="search" aria-label="Find a report" placeholder="Find a report…" value={reportQuery} onChange={event => setReportQuery(event.target.value)} /></div>
      <SectionPicker label="Report" value={type} choices={visibleReports.filter(t => t === type || reportLabel(t).toLowerCase().includes(reportQuery.trim().toLowerCase())).map(t => ({ value: t, label: reportLabel(t) }))} onChange={value => { results.clear(); setReportQuery(''); setType(value as ReportType); setPage(0); }} /><nav className="inventory-tabs report-type-tabs" role="tablist" aria-label="POS reports">{visibleReports.map(t => <button key={t} hidden={!!reportQuery && !reportLabel(t).toLowerCase().includes(reportQuery.trim().toLowerCase())} id={`pos-report-tab-${t}`} type="button" role="tab" aria-selected={t === type} aria-controls="pos-report-panel" className={t === type ? 'active' : ''} onClick={() => { results.clear(); setReportQuery(''); setType(t); setPage(0); }}><ReceiptText size={16} />{reportLabel(t)}</button>)}</nav>
      <section className="report-content" id="pos-report-panel" role="tabpanel" aria-labelledby={`pos-report-tab-${type}`}><ReturnToFilters target="pos-report-filters" /><div id="pos-report-filters" tabIndex={-1} className="card report-filters"><div><h2>{reportLabel(type)}</h2><p>{scopeName} · {range.from} — {range.to}{type === 'table-bills' ? ` · ${fromTime}–${toTime}` : ''}</p></div><label className="field report-outlet-filter"><span>Outlet</span><select aria-label="Report outlet" value={outletFilter} onChange={event => { setOutletFilter(event.target.value); setPage(0); }}><option value="ALL">All outlets</option>{availableOutlets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><DateFilters value={range} onChange={value => { setRange(value); setPage(0); }} />
        {type === 'table-bills' && <div className="table-bill-filters"><label className="field"><span>Table</span><select aria-label="Table for bill report" value={tableId} onChange={event => { setTableId(event.target.value); setPage(0); }}><option value="">Choose a table</option>{tableOptions.map(item => <option key={item.table_id} value={item.table_id}>{item.table_section} · {item.table_name}{outletFilter === 'ALL' ? ` — ${item.outlet_name}` : ''}</option>)}</select></label><label className="field"><span>From time</span><input aria-label="From time" type="time" value={fromTime} onChange={event => { setFromTime(event.target.value); setPage(0); }} /></label><label className="field"><span>To time</span><input aria-label="To time" type="time" value={toTime} onChange={event => { setToTime(event.target.value); setPage(0); }} /></label></div>}
        <ResultSearch search={results} />
        {type === 'nc-department-totals' && <label className="field report-department-filter"><span>Department</span><select aria-label="NC department filter" value={departmentFilter} onChange={event => { setDepartmentFilter(event.target.value); setPage(0); }}><option value="">All departments</option>{(data?.departments ?? []).map(department => <option key={department} value={department}>{department}</option>)}</select></label>}
      </div>
        {type === 'table-bills' && tablesState.error && <LoadError error={tablesState.error} retry={tablesState.reload} />}
        {action.feedback}{state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading ? <Loading text="Preparing your report…" /> : data && <>
          {type === 'cover-charges' && <p className="muted">Dates filter by pass issue date. Redeemed and balance show current amounts after reversals. Expired balances cannot be used. Only the last six characters of each pass are shown.</p>}
          {type === 'payment-details' && <div className="card report-payment-card"><h3>Totals by payment mode</h3><PaymentModeChart payments={data.paymentModes ?? []} /></div>}
          {type === 'table-bills' && !tableId ? <Empty title="Choose a table" text="Select a table and date and time range to view its bills." /> : <>
          <div className="report-totals">{Object.entries(data.totals).map(([key, value]) => <div key={key}><span>{label(key)}</span><strong><ReportValue field={key} value={value} /></strong></div>)}</div>
          <div className="card report-table-card"><div className="section-heading"><h3>{data.totalElements.toLocaleString()} {data.totalElements === 1 ? 'record' : 'records'}</h3><Refresh onClick={state.reload} /></div>
            {displayRows.length ? <div className="table-scroll"><table className={['open-bills','bill-reprints'].includes(type) ? 'data-table compact-records bill-report-records' : 'data-table compact-records'}><thead><tr>{reportColumns.map(column => <th className={moneyColumns.has(column) || /quantity|count/.test(column) || chanceMethods.includes(column) ? "align-right" : undefined} key={column}>{columnTitle(column)}</th>)}</tr></thead><tbody>{displayRows.map((row, index) => <tr key={String(row.id ?? index)}>{columns.map(column => <td data-label={columnTitle(column)} className={moneyColumns.has(column) || /quantity|count/.test(column) || chanceMethods.includes(column) ? 'align-right' : undefined} key={column}>{row[column] && typeof row[column] === 'object' && !(Array.isArray(row[column]) && row[column].length === 0)
                ? <Button className="subtle" onClick={() => setDetail({ title: columnTitle(column), field: column, value: row[column] })}>View {columnTitle(column).toLowerCase()}{Array.isArray(row[column]) ? ' (' + row[column].length + ')' : ''}</Button>
                : column === 'status' && row[column] ? <Badge status={String(row[column])}>{label(String(row[column]))}</Badge>
                : <ReportValue field={chanceMethods.includes(column) ? 'amount' : column} value={row[column] as Amount} timezone={outlet?.timezone} />}</td>)}{['open-bills','bill-reprints'].includes(type) && <td data-label="Action">{row.status === 'OPEN' && can('PRINT_BILL') ? <Button className="subtle" disabled={action.busy} onClick={() => printBillFromReport(row)}><Printer size={15} />Print bill</Button> : row.status === 'PAID' && can('REPRINT_BILL') && Math.abs(Number(row.balance_due ?? 0)) < 0.005 ? <Button className="subtle" disabled={action.busy} onClick={() => printBillFromReport(row)}><Printer size={15} />Reprint receipt</Button> : <span className="muted small-text">—</span>}</td>}</tr>)}</tbody></table></div> : billSearch ? <Empty title="No matching records" text="Try another search or clear the search field." /> : <Empty title="Nothing in this period" text="Choose a different date range, or return after restaurant activity has been recorded." />}
            <div className="pagination"><span>Page {data.page + 1} of {Math.max(1, Math.ceil(data.totalElements / data.size))} · {data.size} per page</span><div><Button className="subtle" disabled={page === 0} onClick={() => setPage(value => value - 1)}><ChevronLeft size={16} />Previous</Button><Button className="subtle" disabled={(page + 1) * data.size >= data.totalElements} onClick={() => setPage(value => value + 1)}>Next<ChevronRight size={16} /></Button></div></div>
          </div></>}
          {type === 'chance-sheet' && <div className="chance-summary-grid"><section className="card"><div className="section-heading"><h3>Remarks Summary</h3></div>{data.paymentSummary?.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Particular</th><th className="align-right">Amount</th></tr></thead><tbody>{data.paymentSummary.map((row,index) => <tr key={index}><td>{outlet?.payment_method_labels?.[String(row.method ?? '')] || label(String(row.method ?? ''))}</td><td className="align-right"><ReportValue field="total" value={row.total} /></td></tr>)}</tbody></table></div> : <p className="muted">No payments or pending bills in this period.</p>}</section>
            <section className="card"><div className="section-heading"><h3>Outlet Wise Summary</h3></div>{data.outletSummary?.length ? <div className="table-scroll"><table className="data-table compact-records"><thead><tr>{outletSummaryColumns.map(column => <th key={column}>{label(column)}</th>)}</tr></thead><tbody>{data.outletSummary.map((row,index) => <tr key={index}>{outletSummaryColumns.map(column => <td data-label={label(column)} className={moneyColumns.has(column) || column === 'bill_count' ? 'align-right' : undefined} key={column}><ReportValue field={column} value={row[column]} /></td>)}</tr>)}</tbody></table></div> : <p className="muted">No outlets in this report scope.</p>}</section></div>}
          <p className="small-text muted">PDF and Excel downloads include the full result set, all summary rows, and the selected date and outlet filters. Exports are limited to 10,000 rows.</p>
        </>}</section></div></div>;
}
