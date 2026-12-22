import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Link2, Printer, RefreshCw, Search, X } from 'lucide-react';
import { api } from './api';
import { Button, Empty, Field, Loading, PaginatedRows, useWorkspace } from './ui';
import type { Catalog, ID, Outlet } from './types';
import { qrSvgData } from './qrCode';

type OutletCatalog = { outlet: Outlet; catalog: Catalog };
type Code = { id: ID; outlet_id: ID; outlet_name: string; table_id: ID; table_name: string; table_section?: string; active: boolean; link_active: boolean; can_reprint: boolean };
type Request = { id: ID; outlet_id: ID; outlet_name: string; order_id?: ID; bill_id?: ID; bill_numbers?: string; request_type: 'ORDER' | 'BILL'; status: string; has_unsent_kot?: boolean; table_name: string; table_section?: string; guest_name: string; guest_mobile: string; created_at: string; reason: string; items: { id: ID; name: string; quantity: number; declined_quantity?: number; decline_reason?: string; variant: string; notes: string; modifiers: { name: string }[] }[] };
const ALL_OUTLETS = 'ALL';
const sameRequests = (left: Request[], right: Request[]) => left.length === right.length && left.every((row, index) => JSON.stringify(row) === JSON.stringify(right[index]));
const tableKey = (outletId: ID, tableId: ID) => `${outletId}|${tableId}`;

export function QrRequestsPage() {
  const { session, branchId, allBranches, can, selectOutlet, navigate } = useWorkspace();
  const [outletFilter, setOutletFilter] = useState(ALL_OUTLETS);
  const [outletCatalogs, setOutletCatalogs] = useState<OutletCatalog[]>([]);
  const [codes, setCodes] = useState<Code[]>([]);
  const [rows, setRows] = useState<Request[]>([]);
  const [requestSection, setRequestSection] = useState<'requests' | 'completed'>('requests');
  const [completedSearch, setCompletedSearch] = useState('');
  const [selectedTable, setSelectedTable] = useState('');
  const [selectedStewards, setSelectedStewards] = useState<Record<ID, ID>>({});
  const [decliningRequestId, setDecliningRequestId] = useState<ID | null>(null);
  const [declineReasons, setDeclineReasons] = useState<Record<ID, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const canManageQr = can('SETTINGS');
  const queueBusy = useRef(false);
  const pageReady = useRef(false);
  const pausePolling = useRef(false);
  const loadGeneration = useRef(0);

  const branchOutlets = useMemo(() => session.outlets.filter(outlet => allBranches || outlet.branch_id === branchId), [session.outlets, allBranches, branchId]);
  const activeOutlets = useMemo(() => outletFilter === ALL_OUTLETS ? branchOutlets : branchOutlets.filter(outlet => outlet.id === outletFilter), [branchOutlets, outletFilter]);
  const tableOptions = useMemo(() => outletCatalogs.flatMap(({ outlet, catalog }) => catalog.tables.map(table => ({ outlet, table })))
    .sort((a, b) => a.outlet.name.localeCompare(b.outlet.name) || (a.table.section_order ?? 0) - (b.table.section_order ?? 0) || a.table.section.localeCompare(b.table.section, undefined, { numeric: true }) || (a.table.sort_order ?? 0) - (b.table.sort_order ?? 0) || a.table.name.localeCompare(b.table.name, undefined, { numeric: true })), [outletCatalogs]);
  const selectedTableOption = tableOptions.find(({ outlet, table }) => tableKey(outlet.id, table.id) === selectedTable);
  const requestRows = rows.filter(row => !['COMPLETED', 'REJECTED'].includes(row.status));
  const completedRows = rows.filter(row => ['COMPLETED', 'REJECTED'].includes(row.status));
  const filteredCompletedRows = completedRows.filter(row => {
    const query = completedSearch.trim().toLocaleLowerCase();
    return !query || [row.bill_numbers, row.guest_name, row.guest_mobile, row.table_name, row.table_section, row.outlet_name, row.id]
      .some(value => String(value || '').toLocaleLowerCase().includes(query));
  });
  const catalogForRequest = (row: Request) => outletCatalogs.find(entry => entry.outlet.id === row.outlet_id)?.catalog;

  const loadPage = useCallback(async () => {
    const generation = ++loadGeneration.current;
    pageReady.current = false;
    setLoading(true);
    setError('');
    try {
      const bundles = await Promise.all(activeOutlets.map(async outlet => {
        const [catalog, requests, outletCodes] = await Promise.all([
          api.catalog(outlet.id),
          api.qrRequests(outlet.id),
          canManageQr ? api.qrCodes(outlet.id) : Promise.resolve([]),
        ]);
        return {
          outlet,
          catalog,
          requests: requests.map(row => ({ ...row, outlet_id: outlet.id, outlet_name: outlet.name }) as Request),
          codes: outletCodes.map(row => ({ ...row, outlet_id: outlet.id, outlet_name: outlet.name }) as Code),
        };
      }));
      if (generation !== loadGeneration.current) return;
      const combinedRows = bundles.flatMap(bundle => bundle.requests).sort((left, right) => {
        const pendingDifference = Number(right.status === 'PENDING') - Number(left.status === 'PENDING');
        return pendingDifference || Date.parse(right.created_at) - Date.parse(left.created_at);
      });
      setOutletCatalogs(bundles.map(({ outlet, catalog }) => ({ outlet, catalog })));
      setRows(combinedRows);
      setCodes(bundles.flatMap(bundle => bundle.codes));
    } catch (e) {
      if (generation === loadGeneration.current) setError(e instanceof Error ? e.message : 'Unable to load QR requests.');
    } finally {
      if (generation === loadGeneration.current) {
        pageReady.current = true;
        setLoading(false);
      }
    }
  }, [activeOutlets, canManageQr]);

  const refreshQueue = useCallback(async (showError = false) => {
    if (!activeOutlets.length || !pageReady.current || queueBusy.current || pausePolling.current) return;
    const generation = loadGeneration.current;
    queueBusy.current = true;
    try {
      const results = await Promise.all(activeOutlets.map(async outlet =>
        (await api.qrRequests(outlet.id)).map(row => ({ ...row, outlet_id: outlet.id, outlet_name: outlet.name }) as Request)));
      if (generation !== loadGeneration.current) return;
      const combined = results.flat().sort((left, right) => {
        const pendingDifference = Number(right.status === 'PENDING') - Number(left.status === 'PENDING');
        return pendingDifference || Date.parse(right.created_at) - Date.parse(left.created_at);
      });
      setRows(current => sameRequests(current, combined) ? current : combined);
      if (showError) setError('');
    } catch (e) {
      if (showError && generation === loadGeneration.current) setError(e instanceof Error ? e.message : 'Unable to refresh guest requests.');
    } finally {
      queueBusy.current = false;
    }
  }, [activeOutlets]);

  const refreshCodes = useCallback(async () => {
    if (!canManageQr || !activeOutlets.length) return;
    const results = await Promise.all(activeOutlets.map(async outlet =>
      (await api.qrCodes(outlet.id)).map(row => ({ ...row, outlet_id: outlet.id, outlet_name: outlet.name }) as Code)));
    setCodes(results.flat());
  }, [activeOutlets, canManageQr]);

  useEffect(() => { void loadPage(); }, [loadPage]);
  useEffect(() => {
    if (!activeOutlets.length) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshQueue();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [activeOutlets.length, refreshQueue]);
  useEffect(() => {
    if (outletFilter !== ALL_OUTLETS && !branchOutlets.some(outlet => outlet.id === outletFilter)) setOutletFilter(ALL_OUTLETS);
  }, [branchOutlets, outletFilter]);
  useEffect(() => {
    if (selectedTable && !tableOptions.some(({ outlet, table }) => tableKey(outlet.id, table.id) === selectedTable)) {
      setSelectedTable('');
      setNewUrl('');
    }
  }, [selectedTable, tableOptions]);

  const setOutletScope = (value: string) => {
    setOutletFilter(value);
    setSelectedTable('');
    setSelectedStewards({});
    setNewUrl('');
  };
  const makeLink = async () => {
    if (!selectedTableOption) return;
    if (!window.confirm('Replace this table QR? Any previously printed QR for this table will stop working.')) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.createQrCode(selectedTableOption.outlet.id, selectedTableOption.table.id);
      setNewUrl(result.url);
      await Promise.all([refreshCodes(), refreshQueue(true)]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create a table link.');
    } finally {
      setBusy(false);
    }
  };
  const showQrLink = async (code: Code) => {
    setBusy(true);
    setError('');
    try {
      const link = await api.qrCodeLink(code.id);
      setSelectedTable(tableKey(code.outlet_id, code.table_id));
      setNewUrl(link.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open this table QR link.');
    } finally {
      setBusy(false);
    }
  };
  const setQrEnabled = async (code: Code, enabled: boolean) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (enabled) await api.enableQrCode(code.id);
      else await api.disableQrCode(code.id);
      if (selectedTable === tableKey(code.outlet_id, code.table_id)) setNewUrl('');
      await refreshCodes();
      setNotice(`${code.table_name} QR ${enabled ? 'enabled' : 'disabled'}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the QR link.');
    } finally {
      setBusy(false);
    }
  };
  const downloadAllQrs = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const results = await Promise.all(activeOutlets.map(outlet => api.fixedTableQrs(outlet.id)));
      const tables = results.flatMap(result => result.tables);
      const disabled = results.flatMap(result => result.disabled);
      if (!tables.length) throw new Error(disabled.length ? 'All table QRs in this selection are disabled.' : 'No tables are configured in this selection.');
      const { downloadTableQrPdf } = await import('./tableQrPdf');
      downloadTableQrPdf(tables, 'Table-QRs.pdf');
      setNotice(`Downloaded ${tables.length} table QR pages.${disabled.length ? ` Disabled tables were excluded · ${disabled.join(', ')}.` : ''}`);
      void refreshCodes().catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not download table QRs.');
    } finally {
      setBusy(false);
    }
  };
  const doAction = async (row: Request, action: 'ACCEPT' | 'REJECT' | 'COMPLETE', reason?: string) => {
    pausePolling.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.handleQrRequest(row.id, action, action === 'ACCEPT' ? selectedStewards[row.id] : undefined,
        action === 'REJECT' ? reason?.trim() : undefined);
      const fallbackMessage = action === 'COMPLETE'
        ? 'Request completed.'
        : action === 'ACCEPT'
          ? 'Request accepted.'
          : 'Request declined.';
      setNotice(result.message || fallbackMessage);
      if (action === 'ACCEPT' && result.orderId) {
        selectOutlet(row.outlet_id);
        if (row.request_type === 'BILL' && result.billId && can('BILL')) navigate({ page: 'bills', billId: result.billId });
        else if (can('ORDER')) navigate({ page: 'pos', orderId: result.orderId });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the guest request.');
    } finally {
      setBusy(false);
      pausePolling.current = false;
      void refreshQueue(true);
    }
  };
  const openOrder = (row: Request) => {
    if (!row.order_id || !can('ORDER')) return;
    selectOutlet(row.outlet_id);
    navigate({ page: 'pos', orderId: row.order_id });
  };
  const openRequestedBill = (row: Request) => {
    selectOutlet(row.outlet_id);
    if (row.bill_id && can('BILL')) navigate({ page: 'bills', billId: row.bill_id });
    else if (row.order_id && can('ORDER')) navigate({ page: 'pos', orderId: row.order_id });
  };

  const qrImage = useMemo(() => newUrl ? 'data:image/svg+xml,' + encodeURIComponent(qrSvgData(newUrl)) : undefined, [newUrl]);
  if (loading) return <div className="page"><Loading text="Loading QR requests…" /></div>;
  return <div className="page">
    <div className="page-heading">
      <div><span className="eyebrow">GUEST SERVICE</span><h1>QR table requests</h1><p>Review requests from your selected outlet or across all outlets in this branch. Accepting an order adds it to the table’s normal POS order.</p></div>
      <Button className="secondary" onClick={() => void loadPage()}><RefreshCw size={16} />Refresh</Button>
    </div>
    {error && <div className="notice error" role="alert">{error}</div>}
    {notice && <div className="notice success" role="status">{notice}</div>}
    {!branchOutlets.length && <Empty title="No accessible outlets" text="Ask an owner to assign this login to an outlet in the selected branch." />}
    {!!branchOutlets.length && <section className="card qr-outlet-filter">
      <Field label="Outlet">
        <select value={outletFilter} onChange={event => setOutletScope(event.target.value)} aria-label="Filter QR orders by outlet">
          <option value={ALL_OUTLETS}>All outlets</option>
          {branchOutlets.map(outlet => <option key={outlet.id} value={outlet.id}>{outlet.name}</option>)}
        </select>
      </Field>
      <p className="muted">{outletFilter === ALL_OUTLETS ? `Showing requests and QR links from all ${activeOutlets.length} accessible outlets in ${branchId === 'ALL' ? 'your selected view' : session.branches?.find(branch => branch.id === branchId)?.name || 'this branch'}.` : `Showing requests and tables for ${activeOutlets[0]?.name}.`}</p>
    </section>}

    {!!activeOutlets.length && <section className="card">
      <div className="section-heading"><div><h2>Guest requests</h2><p>Refreshes automatically every five seconds.</p></div></div>
      {!can('ORDER') && <div className="notice info">This login can handle QR requests. Assign the regular Order permission too if this staff member should open accepted orders and send their KOTs.</div>}
      <div className="qr-request-tabs" role="tablist" aria-label="Guest request status">
        <button type="button" role="tab" aria-selected={requestSection === 'requests'} className={requestSection === 'requests' ? 'active' : ''} onClick={() => setRequestSection('requests')}>Requests <span>{requestRows.length}</span></button>
        <button type="button" role="tab" aria-selected={requestSection === 'completed'} className={requestSection === 'completed' ? 'active' : ''} onClick={() => setRequestSection('completed')}>Completed <span>{completedRows.length}</span></button>
      </div>
      {requestSection === 'completed' && <div className="search-box qr-completed-search"><Search size={17} /><input aria-label="Search completed requests" value={completedSearch} onChange={event => setCompletedSearch(event.target.value)} placeholder="Bill number, guest, table…" /></div>}
      {(requestSection === 'requests' ? requestRows : filteredCompletedRows).length ? <div className="qr-request-list">{(requestSection === 'requests' ? requestRows : filteredCompletedRows).map(row => {
        const stewards = catalogForRequest(row)?.stewards.filter(steward => steward.active) || [];
        const needsAction = requestSection === 'requests' && (
          (row.request_type === 'BILL' && !['COMPLETED', 'REJECTED'].includes(row.status)) ||
          (row.request_type === 'ORDER' && row.status === 'ACCEPTED' && row.has_unsent_kot === true)
        );
        const displayedStatus = row.request_type === 'ORDER' && row.status === 'ACCEPTED' && row.has_unsent_kot === true
          ? 'KOT pending'
          : row.status;
        return <article className={`card qr-request-card${needsAction ? ' needs-action' : ''}`} key={row.id}>
          <div className="section-heading"><div>
            <h3>{row.request_type === 'ORDER' ? 'Order request' : 'Bill request'} · {row.table_name}{row.table_section ? ` · ${row.table_section}` : ''}</h3>
            {outletFilter === ALL_OUTLETS && <p>{row.outlet_name}</p>}<div className="qr-request-guest"><strong>Guest: {row.guest_name}</strong><a href={`tel:${row.guest_mobile}`}>{row.guest_mobile}</a><span>{new Date(row.created_at).toLocaleString()}</span></div>
            {row.bill_numbers && <p className="qr-request-bills">Bills: {row.bill_numbers.split(',').map(number => `#${number}`).join(', ')}</p>}
          </div><div className="qr-request-badges">{needsAction && <span className="qr-action-needed"><span aria-hidden="true" />Action needed</span>}<span className={`badge ${displayedStatus.toLowerCase().replaceAll(' ', '-')}`}>{displayedStatus}</span></div></div>
          {row.items?.length > 0 && <ul>{row.items.map(item => { const declined = Number(item.declined_quantity || 0); const accepted = Math.max(0, item.quantity - declined); return <li key={item.id}>{accepted > 0 && <>{accepted} × {item.name}{item.variant ? ` (${item.variant})` : ''}{item.modifiers?.length ? ` · ${item.modifiers.map(modifier => modifier.name).join(', ')}` : ''}{item.notes ? ` · ${item.notes}` : ''}{declined > 0 ? ' · Accepted' : ''}</>}{declined > 0 && <><strong className="danger-text">{accepted > 0 ? ' · ' : ''}{declined} × {item.name} · Declined</strong>{item.decline_reason && <span className="muted"> — {item.decline_reason}</span>}</>}</li>; })}</ul>}
          {row.status === 'ACCEPTED' && row.request_type === 'ORDER' && row.order_id && <p className="muted">Saved to the POS order. {row.has_unsent_kot ? 'KOT is still pending; reopen this request to send it.' : 'This request stays here until the linked bill is settled.'}</p>}
          {row.reason && <p>{row.reason}</p>}
          {row.status === 'PENDING' && <div className="heading-actions">
            {row.request_type === 'ORDER' && <Field label="Waiter"><select value={selectedStewards[row.id] || ''} onChange={event => setSelectedStewards(current => ({ ...current, [row.id]: event.target.value }))}>
              <option value="">Choose a waiter</option>{stewards.map(steward => <option key={steward.id} value={steward.id}>{steward.name}</option>)}
            </select></Field>}
            <Button disabled={busy || (row.request_type === 'ORDER' && !selectedStewards[row.id])} onClick={() => void doAction(row, 'ACCEPT')}><Check size={15} />Accept</Button>
            {decliningRequestId === row.id ? <>
              <Field label="Reason shown to guest"><textarea value={declineReasons[row.id] || ''} maxLength={500} onChange={event => setDeclineReasons(current => ({ ...current, [row.id]: event.target.value }))} placeholder="Explain why this request cannot be accepted" /></Field>
              <Button className="secondary" disabled={busy || (declineReasons[row.id] || '').trim().length < 3} onClick={() => void doAction(row, 'REJECT', declineReasons[row.id])}><X size={15} />Confirm decline</Button>
              <Button className="subtle" disabled={busy} onClick={() => setDecliningRequestId(null)}>Keep request</Button>
            </> : <Button className="secondary" disabled={busy} onClick={() => setDecliningRequestId(row.id)}><X size={15} />Decline</Button>}
          </div>}
          {row.status === 'ACCEPTED' && row.request_type === 'ORDER' && row.order_id && can('ORDER') && <Button className="secondary" onClick={() => openOrder(row)}>Open order · send KOT</Button>}
          {row.status === 'ACCEPTED' && row.request_type === 'BILL' && (can('BILL') || can('ORDER')) && <Button className="secondary" onClick={() => openRequestedBill(row)}>{row.bill_id && can('BILL') ? 'Open bill' : 'Open order to create bill'}</Button>}
        </article>;
      })}</div> : <Empty title={requestSection === 'completed' ? 'No completed requests yet' : 'No guest requests yet'} text={requestSection === 'completed' ? completedSearch ? 'No completed requests match that search.' : 'Completed and declined requests will appear here.' : 'New order and bill requests from the selected outlet scope will appear here.'} />}
    </section>}

    {canManageQr && !!activeOutlets.length && <details className="card qr-links-panel"><summary>Table QR links · manage and print</summary>
      <p>Download the fixed QRs for the selected outlets. Each table has one page with its name above the QR.</p>
      <Button className="secondary" disabled={busy || !activeOutlets.length} busy={busy} onClick={() => void downloadAllQrs()}><Download size={16} />Download All Table QRs (PDF)</Button>
      <details>
        <summary>Advanced QR replacement</summary>
      <p>Replacing a link disables the old QR. Use this only when a table needs a new link.</p>
      <div className="form-grid">
        <Field label="Outlet · table">
          <select value={selectedTable} onChange={event => { setSelectedTable(event.target.value); setNewUrl(''); }}>
            <option value="">Select a table</option>
            {tableOptions.map(({ outlet, table }) => <option key={tableKey(outlet.id, table.id)} value={tableKey(outlet.id, table.id)}>
              {outletFilter === ALL_OUTLETS ? `${outlet.name} · ${table.section} · ${table.name}` : `${table.section} · ${table.name}`}
            </option>)}
          </select>
        </Field>
        <div className="field"><span>&nbsp;</span><Button disabled={!selectedTableOption || busy} busy={busy} onClick={() => void makeLink()}><Link2 size={16} />Replace QR link</Button></div>
      </div>
      </details>
      {newUrl && selectedTableOption && createPortal(
        <div className="table-qr-print" aria-hidden="true">
          <strong>{selectedTableOption.table.name}</strong>
          <div><img alt="" src={qrImage} /></div>
        </div>, document.body
      )}
      {newUrl && selectedTableOption && <div className="notice info qr-ready">
        <div><strong>{selectedTableOption.outlet.name} · {selectedTableOption.table.section} · {selectedTableOption.table.name}</strong>
          <div className="qr-link-output"><a href={newUrl} target="_blank" rel="noreferrer">{newUrl}</a>
            <Button className="secondary" onClick={() => void navigator.clipboard.writeText(newUrl)}><Copy size={15} />Copy link</Button>
            <Button className="secondary" onClick={() => window.open(newUrl, '_blank', 'noopener,noreferrer')}><ExternalLink size={15} />Open</Button>
            <Button className="secondary" onClick={() => window.print()}><Printer size={15} />Print QR</Button>
          </div>
          <small>Customer orders stay pending until a staff member accepts them.</small>
        </div>
        <img className="table-qr-image" alt={`Scannable QR code for ${selectedTableOption.outlet.name}, ${selectedTableOption.table.section}, ${selectedTableOption.table.name}`} src={qrImage} />
      </div>}
      {codes.length > 0 && <div className="table-scroll mobile-card-table"><table className="data-table"><thead><tr>
        {outletFilter === ALL_OUTLETS && <th>Outlet</th>}<th>Table</th><th>Section</th><th>Link</th><th>Action</th>
      </tr></thead><tbody><PaginatedRows rows={codes} columns={outletFilter === ALL_OUTLETS ? 5 : 4} renderRow={code => <tr key={code.id}>
        {outletFilter === ALL_OUTLETS && <td data-label="Outlet">{code.outlet_name}</td>}<td data-label="Table">{code.table_name}</td><td data-label="Section">{code.table_section || 'Tables'}</td><td data-label="Link">{code.link_active ? 'Active' : 'Disabled'}</td>
        <td data-label="Actions">{code.link_active && <div className="heading-actions">
          {code.can_reprint ? <Button className="secondary" disabled={busy} onClick={() => void showQrLink(code)}><Printer size={15} />View / print</Button> : <span className="muted">Download all QRs to prepare a fixed link. Existing printed QRs stay active.</span>}
          <Button className="subtle" disabled={busy} onClick={() => void setQrEnabled(code, false)}><X size={15} />Disable</Button>
        </div>}{!code.link_active && <Button className="secondary" disabled={busy} onClick={() => void setQrEnabled(code, true)}><Check size={15} />Enable</Button>}</td>
      </tr>} /></tbody></table></div>}
    </details>}
  </div>;
}
