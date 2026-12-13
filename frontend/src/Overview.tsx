import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowRight, Banknote, ChartNoAxesCombined, ChevronLeft, ChevronRight, Clock3, CreditCard, FileSpreadsheet, FileText, LayoutGrid, Plus, ReceiptText, Search, Users } from 'lucide-react';
import { api } from './api';
import { reportTypes } from './types';
import type { PaymentModeTotal, ReportType, RestaurantTable } from './types';
import { Badge, Button, DateFilters, Empty, label, LoadError, Loading, number, PageHeader, Refresh, useAction, useDateRange, useLoad, useMoney, useWorkspace } from './ui';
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

export function TablesPage() {
  const { session, branchId, branchName, selectOutlet, navigate, can } = useWorkspace(); const format = useMoney();
  const branchOutlets = branchId === 'ALL'
    ? session.outlets
    : session.outlets.filter(outlet => outlet.branch_id === branchId);
  const [activeOutletId, setActiveOutletId] = useState<string>('ALL');
  const outletKey = branchOutlets.map(outlet => outlet.id).join(',');
  const state = useLoad(() => Promise.all(branchOutlets.map(async outlet => ({ outlet, catalog: await api.catalog(outlet.id) }))), [branchId, outletKey]);
  const [search, setSearch] = useState('');
  const outletTables = (state.data ?? []).map(({ outlet, catalog }) => ({
    outlet,
    tables: catalog.tables.filter(table => `${table.name} ${table.section || ''}`.toLowerCase().includes(search.toLowerCase())),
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
    const startAnother = () => { selectOutlet(outletId); navigate({ page: 'pos', tableId: table.id, newTableOrder: true }); };
    const pendingBills = (table.pending_bills || []).filter(bill => bill.status === 'OPEN' || Number(bill.balance_due) > 0.005);
    return <article key={table.id} className={`floor-table ${runningOrders ? 'in-service' : ''}`}>
      <button type="button" className="floor-table-main" onClick={resume} aria-label={runningOrders ? `Resume latest order at ${table.name}` : `Seat guests at ${table.name}`}>
        <div className="table-card-top"><span className={`status-dot ${runningOrders ? 'occupied' : 'available'}`} /></div>
        <div className="table-diagram" aria-hidden="true"><span className="seat top" /><span className="seat left" /><span className="table-surface" /><span className="seat right" /><span className="seat bottom" /></div>
        <strong className="table-name">{table.name}</strong>
        <div className="table-card-bottom"><span><Users size={14} /> {table.seats} seats</span><Badge status={runningOrders ? table.order_status || 'OPEN' : 'AVAILABLE'}>{runningOrders > 0 ? `${runningOrders} ${runningOrders === 1 ? 'order' : 'orders'} running` : undefined}</Badge></div>
      </button>
      <div className="floor-table-actions"><button className="table-action" onClick={resume}>{runningOrders ? table.order_status === 'BILL_PENDING' ? 'Resume latest · settle bill' : `Resume latest${runningOrders > 1 ? ` of ${runningOrders}` : ''}` : 'Seat your guests'} <ArrowRight size={15} /></button>{runningOrders > 0 && <button className="table-new-order" onClick={startAnother}><Plus size={14} />Start new order</button>}</div>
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
      <div className="floor-summary"><div><span className="status-dot available" /><strong>{displayedTables.filter(table => !table.active_order_id).length}</strong> available</div><div><span className="status-dot occupied" /><strong>{displayedTables.filter(table => table.active_order_id).length}</strong> in service</div><div><Users size={16} /><strong>{displayedTables.reduce((sum, table) => sum + table.seats, 0)}</strong> configured seats</div></div>
      <div className="toolbar"><div className="search-box"><Search size={17} /><input aria-label="Find a table" placeholder="Find a table…" value={search} onChange={event => setSearch(event.target.value)} /></div></div>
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
      {state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading && !state.data ? <Loading text="Loading outlets and tables…" /> : displayedGroups.map(({ outlet, tables }) => <section className="branch-floor-outlet" key={outlet.id}><div className="section-heading"><div><h2>{outlet.name} {branchId === 'ALL' && outlet.branch_name ? <small className="muted"> · {outlet.branch_name}</small> : null}</h2><p>{tables.length} {tables.length === 1 ? 'table' : 'tables'} · {outlet.service_modes?.map(label).join(' · ') || 'Service outlet'}</p></div></div>{tables.length ? sectionGroups(tables).map(({ section, tables: sectionTables }) => <section className="floor-section-group" key={section} aria-label={`${section} section`}><div className="floor-section-heading"><h3>{section}</h3><span>{sectionTables.length} {sectionTables.length === 1 ? 'table' : 'tables'}</span></div><div className="table-grid">{sectionTables.map(table => renderTable(table, outlet.id))}</div></section>) : <p className="muted branch-floor-empty">{search ? 'No table in this outlet matches your search.' : 'No tables configured for this outlet yet.'}</p>}</section>)}
      {!state.loading && !state.error && branchOutlets.length > 0 && displayedTables.length === 0 && search && <Empty title="No matching tables" text="Try a table name or section." />}
    </>}
  </div>;
}

const paymentNames: Record<string, string> = { CASH: 'Cash', CARD: 'Card', UPI: 'UPI' };
const moneyColumns = new Set(['amount', 'average_bill', 'subtotal', 'discount', 'sale', 'tax', 'cgst', 'sgst', 'taxable', 'total', 'before_rounding', 'rounding', 'grand', 'unit_price', 'unitPrice', 'cashTendered', 'change']);
const hiddenReportField = (key: string) => key === 'id' || /(?:_id|_ids|Id|Ids|Job)$/.test(key);
const reportLabel = (type: ReportType) =>
  type === 'branch-sales' ? 'Branch sales' : type === 'outlet-sales' ? 'Outlet sales' : type === 'chance-sheet' ? 'Cash Sheet' : type === 'round-off' ? 'Round-off report' : type === 'service-charges' ? 'Service charges' :
    type === 'nc-kots' ? 'NC KOTs by department' : type === 'kot-cancellations' ? 'KOT voids and cancellations' :
      type === 'payment-details' ? 'Payment Details' : label(type);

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
  const { session, branchId, branchName, outlet } = useWorkspace();
  const [type, setType] = useState<ReportType>('chance-sheet');
  const [range, setRange] = useDateRange(); const [page, setPage] = useState(0); const [outletFilter, setOutletFilter] = useState('ALL');
  useEffect(() => { setOutletFilter('ALL'); setPage(0); }, [branchId]);
  const availableOutlets = session.outlets.filter(item => branchId === 'ALL' || item.branch_id === branchId);
  const reportOutletId = outletFilter === 'ALL' ? undefined : outletFilter;
  const selectedOutlet = availableOutlets.find(item => item.id === outletFilter);
  const scopeName = selectedOutlet?.name ?? branchName;
  const state = useLoad(() => api.report(type, branchId, reportOutletId, range, page), [type, branchId, reportOutletId, range.from, range.to, page]);
  const action = useAction(); const data = state.data;

  const rows = data?.rows ?? [];
  const chanceMethods = type === 'chance-sheet' ? [...new Set((data?.paymentSummary ?? []).map(row => String(row.method ?? '')).filter(method => method && method !== 'Bill Pending'))] : [];
  const displayRows = type === 'chance-sheet' ? rows.map(row => {
    const modes = row.payment_modes && typeof row.payment_modes === 'object' ? row.payment_modes as Record<string, unknown> : {};
    return { ...row, ...Object.fromEntries(chanceMethods.map(method => [method, modes[method] ?? 0])) };
  }) : rows;
  const columns = type === 'chance-sheet'
    ? ['outlet','bill_number','date','time','sale','tax','cgst','sgst','total','rounding','grand',...chanceMethods,'status']
    : [...new Set(rows.flatMap(row => Object.keys(row)))].filter(key => !hiddenReportField(key));
  const loadAll = async () => {
    const first = await api.report(type, branchId, reportOutletId, range, 0, 200);
    if (first.totalElements > 10000) throw new Error('This report is over the 10,000-row export limit. Narrow the date range and try again.');
    const allRows = [...first.rows];
    for (let currentPage = 1; currentPage * first.size < first.totalElements; currentPage++) {
      const next = await api.report(type, branchId, reportOutletId, range, currentPage, first.size);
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
    }) : full.rows;
    const exportColumns = type === 'chance-sheet'
      ? ['outlet','bill_number','date','time','sale','tax','cgst','sgst','total','rounding','grand',...allMethods,'status']
      : [...new Set(fullRows.flatMap(row => Object.keys(row)))].filter(key => !hiddenReportField(key));
    const title = reportLabel(type);
    if (format === 'pdf') await downloadReportPdf({ title, scope: scopeName, range: `${range.from} — ${range.to}`, rows: fullRows,
      columns: exportColumns, totals: full.totals, chanceSheet: type === 'chance-sheet', outletSummary: full.outletSummary, paymentSummary: full.paymentSummary });
    else await downloadReportExcel({ title, scope: scopeName, from: range.from, to: range.to, rows: fullRows, columns: exportColumns,
      totals: full.totals, chanceSheet: type === 'chance-sheet', outletSummary: full.outletSummary, paymentSummary: full.paymentSummary });
  }, `${format === 'pdf' ? 'PDF' : 'Excel'} report downloaded for ${scopeName}.`);
  const outletSummaryColumns = ['name','bill_count','sale','tax','cgst','sgst','grand'];
  return <div className="page report-page"><PageHeader eyebrow="KNOW YOUR RESTAURANT" title="Clarity, on the record." description="Outlet-level sales and audit reports, with printable exports for your records." actions={<div className="report-download-actions"><Button className="secondary" onClick={() => exportAction('pdf')} busy={action.busy} disabled={action.blocked}><FileText size={16} />Download PDF</Button><Button onClick={() => exportAction('excel')} busy={action.busy} disabled={action.blocked}><FileSpreadsheet size={16} />Download Excel</Button></div>} />
    <div className="report-page-body"><nav className="inventory-tabs report-type-tabs" role="tablist" aria-label="POS reports">{reportTypes.map(t => <button key={t} id={`pos-report-tab-${t}`} type="button" role="tab" aria-selected={t === type} aria-controls="pos-report-panel" className={t === type ? 'active' : ''} onClick={() => { setType(t); setPage(0); }}><ReceiptText size={16} />{reportLabel(t)}</button>)}</nav>
      <section className="report-content" id="pos-report-panel" role="tabpanel" aria-labelledby={`pos-report-tab-${type}`}><div className="card report-filters"><div><h2>{reportLabel(type)}</h2><p>{scopeName} · {range.from} — {range.to}</p></div><label className="field report-outlet-filter"><span>Outlet</span><select aria-label="Report outlet" value={outletFilter} onChange={event => { setOutletFilter(event.target.value); setPage(0); }}><option value="ALL">All outlets</option>{availableOutlets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><DateFilters value={range} onChange={value => { setRange(value); setPage(0); }} /></div>
        {action.feedback}{state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading ? <Loading text="Preparing your report…" /> : data && <>
          {type === 'payment-details' && <div className="card report-payment-card"><h3>Totals by payment mode</h3><PaymentModeChart payments={data.paymentModes ?? []} /></div>}
          <div className="report-totals">{Object.entries(data.totals).map(([key, value]) => <div key={key}><span>{label(key)}</span><strong><ReportValue field={key} value={value} /></strong></div>)}</div>
          <div className="card report-table-card"><div className="section-heading"><h3>{data.totalElements.toLocaleString()} {data.totalElements === 1 ? 'record' : 'records'}</h3><Refresh onClick={state.reload} /></div>
            {displayRows.length ? <div className="table-scroll"><table className="data-table"><thead><tr>{columns.map(column => <th key={column}>{type === 'chance-sheet' && chanceMethods.includes(column) ? label(column) : label(column)}</th>)}</tr></thead><tbody>{displayRows.map((row, index) => <tr key={index}>{columns.map(column => <td className={moneyColumns.has(column) ? 'align-right' : undefined} key={column}><ReportValue field={column} value={row[column]} timezone={outlet?.timezone} /></td>)}</tr>)}</tbody></table></div> : <Empty title="Nothing in this period" text="Choose a different date range, or return after restaurant activity has been recorded." />}
            <div className="pagination"><span>Page {data.page + 1} of {Math.max(1, Math.ceil(data.totalElements / data.size))} · {data.size} per page</span><div><Button className="subtle" disabled={page === 0} onClick={() => setPage(value => value - 1)}><ChevronLeft size={16} />Previous</Button><Button className="subtle" disabled={(page + 1) * data.size >= data.totalElements} onClick={() => setPage(value => value + 1)}>Next<ChevronRight size={16} /></Button></div></div>
          </div>
          {type === 'chance-sheet' && <div className="chance-summary-grid"><section className="card"><div className="section-heading"><h3>Remarks Summary</h3></div>{data.paymentSummary?.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Particular</th><th className="align-right">Amount</th></tr></thead><tbody>{data.paymentSummary.map((row,index) => <tr key={index}><td>{outlet?.payment_method_labels?.[String(row.method ?? '')] || label(String(row.method ?? ''))}</td><td className="align-right"><ReportValue field="total" value={row.total} /></td></tr>)}</tbody></table></div> : <p className="muted">No payments or pending bills in this period.</p>}</section>
            <section className="card"><div className="section-heading"><h3>Outlet Wise Summary</h3></div>{data.outletSummary?.length ? <div className="table-scroll"><table className="data-table"><thead><tr>{outletSummaryColumns.map(column => <th key={column}>{label(column)}</th>)}</tr></thead><tbody>{data.outletSummary.map((row,index) => <tr key={index}>{outletSummaryColumns.map(column => <td className={moneyColumns.has(column) || column === 'bill_count' ? 'align-right' : undefined} key={column}><ReportValue field={column} value={row[column]} /></td>)}</tr>)}</tbody></table></div> : <p className="muted">No outlets in this report scope.</p>}</section></div>}
          <p className="small-text muted">PDF and Excel downloads include the full result set, all summary rows, and the selected date and outlet filters. Exports are limited to 10,000 rows.</p>
        </>}</section></div></div>;
}
