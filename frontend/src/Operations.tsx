import { useEffect, useRef, useState } from 'react';
import { ArrowRight, BellRing, ChefHat, Check, Clock3, FileSearch, Maximize2, Plus, Printer, RefreshCw, Route, Search, Send, Trash2, Volume2, VolumeX } from 'lucide-react';
import { api } from './api';
import type { Catalog, Kot, PrintJob, RoutingPreview } from './types';
import { Badge, Button, dateTime, Empty, Field, itemName, label, LoadError, Loading, Modal, PageHeader, PaginatedRows, ReasonDialog, Refresh, useAction, useLoad, useWorkspace } from './ui';

const progress: Record<string, string> = { QUEUED: 'PREPARING', PREPARING: 'READY', READY: 'SERVED' };
export function KitchenPage() {
  const { session, can } = useWorkspace();
  const outlets = session.outlets;
  const outletKey = outlets.map(outlet => outlet.id).join(',');
  const [selectedOutletId, setSelectedOutletId] = useState('ALL');
  const visibleOutletIds = selectedOutletId === 'ALL' ? outlets.map(outlet => outlet.id) : [selectedOutletId];
  const state = useLoad(async () => (await Promise.all(visibleOutletIds.map(id => api.kots(id))))
    .flat().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)), [selectedOutletId, outletKey]);
  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') state.reload();
    };
    const timer = window.setInterval(refreshWhenVisible, 5000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [state.reload]);
  const action = useAction(state.reload);
  const [previewTicket, setPreviewTicket] = useState<Kot | null>(null);
  const [filter, setFilter] = useState('live'); const [dialog, setDialog] = useState<{ ticket: Kot; type: 'cancel' | 'reprint' } | null>(null);
  const tickets = state.data || []; const visible = tickets.filter(t => filter === 'all' || (filter === 'live' ? !['SERVED', 'CANCELLED'].includes(t.status) : t.status === filter));
  const outletNames = new Map(outlets.map(outlet => [outlet.id, `${outlet.name}${outlet.branch_name ? ` · ${outlet.branch_name}` : ''}`]));
  return <div className="page">
    <PageHeader eyebrow="BEHIND THE PASS" title="Good things are cooking." description="Every ticket, every detail. Keep the whole kitchen in step." actions={<Refresh onClick={state.reload} busy={state.loading} />} />
    <div className="kitchen-outlet-filter"><Field label="Outlet"><select aria-label="Kitchen outlet filter" value={selectedOutletId} onChange={event => setSelectedOutletId(event.target.value)}>
      <option value="ALL">All outlets</option>{outlets.map(outlet => <option key={outlet.id} value={outlet.id}>{outletNames.get(outlet.id)}</option>)}
    </select></Field><p className="small-text muted">All outlets shows the outlets assigned to this login.</p></div>
    <div className="kitchen-stats">{['QUEUED', 'PREPARING', 'READY'].map(status => <button key={status} className={filter === status ? 'selected' : ''} onClick={() => setFilter(status)}><span className={`status-dot ${status.toLowerCase()}`} /><span>{label(status)}</span><strong>{tickets.filter(t => t.status === status).length}</strong></button>)}</div>
    <div className="toolbar"><div className="tabs">{[['live', 'Live tickets'], ['SERVED', 'Served'], ['CANCELLED', 'Cancelled'], ['all', 'All tickets']].map(([value, title]) => <button key={value} className={filter === value ? 'active' : ''} onClick={() => setFilter(value)}>{title}</button>)}</div><span className="small-text muted"><Clock3 size={14} />Updates automatically every 5 seconds while this page is visible.</span></div>
    {action.feedback}{state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading && !state.data ? <Loading /> : visible.length ? <div className="kitchen-grid">{visible.map(ticket => <article className={`ticket-card ${ticket.status.toLowerCase()}`} key={ticket.id}>
      <div className="ticket-top"><div><span className="eyebrow">#{ticket.kot_number || ticket.id.slice(0, 8)}</span><h2>{ticket.table_name || label(ticket.service_mode)}</h2>{ticket.table_section && <span className="small-text"><strong>{ticket.table_section}</strong> section</span>}<span className="small-text muted">{outletNames.get(ticket.outlet_id) || 'Outlet'} · Order #{ticket.order_number}</span></div><Badge status={ticket.status} /></div>
      <div className="ticket-meta"><span><Clock3 size={14} />{dateTime(ticket.created_at)}</span>{ticket.printer_name && <span>{ticket.printer_name}</span>}</div>
      <button className="text-button" onClick={() => setPreviewTicket(ticket)}>Preview ticket</button>
      <div className="ticket-items">{ticket.items.map((line, i) => <div className={`ticket-item-row ${line.ready ? 'is-ready' : ''}`} key={line.id || i}><span className="ticket-qty">{line.active_quantity ?? line.quantity}</span><div className="ticket-item-content"><strong>{itemName(line)}</strong>{ticket.shared_ticket && <small>Serve at {line.serving_section} {line.serving_table}</small>}{line.variant && <small>{line.variant}</small>}{!!line.modifiers?.length && <small>+ {line.modifiers.map(m => typeof m === 'string' ? m : m.name).join(', ')}</small>}{line.notes && <p className="kitchen-note">{line.notes}</p>}</div>{can('KITCHEN') && ticket.status === 'PREPARING' && !line.order_item_cancelled && Number(line.active_quantity ?? line.quantity) > 0 && <Button className={line.ready ? 'secondary item-ready-button' : 'item-ready-button'} disabled={action.blocked || line.ready} onClick={() => void action.run(async () => { await api.kotItemReady(ticket.id, line.id); state.reload(); }, `${itemName(line)} marked ready.`)}>{line.ready ? <><Check size={15} />Ready</> : 'Mark ready'}</Button>}</div>)}</div>
      <div className="ticket-actions">{can('KITCHEN') && progress[ticket.status] && <Button className={`full ${ticket.status === 'PREPARING' ? 'green-button' : ticket.status === 'READY' ? 'secondary' : ''}`} disabled={action.blocked} onClick={() => void action.run(async () => { await api.kotStatus(ticket.id, progress[ticket.status]); state.reload(); }, ticket.status === 'PREPARING' ? 'All active ticket items marked ready.' : `Ticket moved to ${label(progress[ticket.status])}.`)}>{ticket.status === 'QUEUED' ? <ChefHat size={16} /> : <Check size={16} />}{ticket.status === 'QUEUED' ? 'Start preparing' : ticket.status === 'PREPARING' ? 'Mark all items ready' : 'Mark as served'}<ArrowRight size={16} /></Button>}
        <div className="ticket-secondary">{ticket.status === 'READY' && can('KITCHEN') && <button className="text-button ready-bell-button" disabled={action.blocked} onClick={() => void action.run(async () => { await api.announceKotReady(ticket.id); state.reload(); }, 'Ready announcement sent to the Order Display. Ring again if the customer has not arrived.') }><BellRing size={15} />Ring ready bell</button>}{(ticket.nc_department_name ? can('REPRINT_NC_KOT') : can('REPRINT_KOT')) && <button className="text-button" disabled={action.blocked} onClick={() => setDialog({ ticket, type: 'reprint' })}><Printer size={14} />Reprint ticket</button>}{!ticket.shared_ticket && can('CANCEL') && ticket.status !== 'CANCELLED' && <button className="text-button danger-text" disabled={action.blocked} onClick={() => setDialog({ ticket, type: 'cancel' })}>Cancel ticket</button>}</div>
      </div>
    </article>)}</div> : <Empty title="A clear pass" text={filter === 'live' ? 'Kitchen tickets will appear here when the floor sends an order. Enjoy a moment of calm.' : 'There are no tickets in this view.'} />}
    {previewTicket && <Modal title="Kitchen ticket preview" onClose={() => setPreviewTicket(null)}>
      <article className="receipt classic-kot-preview">
        <header className="receipt-header"><div className="receipt-title">KITCHEN KOT</div></header>
        <div className="kot-preview-table">TABLE { [previewTicket.table_section, previewTicket.table_name].filter(Boolean).join(' ') || label(previewTicket.service_mode) }</div>
        <div className="receipt-meta"><span>KOT #{previewTicket.kot_number || previewTicket.id.slice(0, 8)}</span><span>{label(previewTicket.service_mode)}</span><span className="receipt-meta-wide">{dateTime(previewTicket.created_at)}</span><span className="receipt-meta-wide">Order: {previewTicket.order_number}</span></div>
        {previewTicket.items.map((line, i) => <div className="kot-preview-line" key={line.id || i}><strong>{line.active_quantity ?? line.quantity}</strong><div><b>{itemName(line).toUpperCase()}</b>{line.variant && <small>{line.variant}</small>}{!!line.modifiers?.length && <small>{line.modifiers.map(m => typeof m === 'string' ? m : m.name).join(', ')}</small>}{line.notes && <small>Note: {line.notes}</small>}</div></div>)}
        <div className="kot-preview-total">TOTAL QTY <strong>{previewTicket.items.reduce((sum, line) => sum + Number(line.active_quantity ?? line.quantity), 0)}</strong></div>
      </article>
    </Modal>}
    {dialog && <ReasonDialog title={dialog.type === 'cancel' ? 'Cancel this kitchen ticket?' : 'Reprint kitchen ticket'} text={dialog.type === 'cancel' ? 'All quantities on this ticket will be cancelled on the order. A cancellation print job will be queued. Billed orders cannot be changed.' : 'A new copy of the original ticket will be queued. This does not confirm physical printing.'} danger={dialog.type === 'cancel'} onClose={() => { setDialog(null); state.reload(); }} onConfirm={async reason => { if (dialog.type === 'cancel') await api.cancelKot(dialog.ticket.id, reason); else await api.reprintKot(dialog.ticket.id, reason); state.reload(); }} />}
  </div>;
}

type DisplayStage = 'QUEUED' | 'PREPARING' | 'READY';
type DisplayLine = Kot['items'][number] & { kotId: string; kotNumber?: string; outletName: string; tableName?: string; tableSection?: string; serviceMode: string; orderNumber: string; stage: DisplayStage };
type DisplayOrder = { id: string; orderNumber: string; tableName?: string; tableSection?: string; serviceMode: string; outlets: string[]; lines: DisplayLine[]; stage: DisplayStage; ready: boolean; readyAnnouncement?: string; createdAt: string };

export function OrderDisplayPage() {
  const { session } = useWorkspace();
  const outlets = session.outlets;
  const outletKey = outlets.map(outlet => outlet.id).join(',');
  const outletNames = new Map(outlets.map(outlet => [outlet.id, outlet.name]));
  const state = useLoad(async () => (await Promise.all(outlets.map(outlet => api.kots(outlet.id)))).flat(), [outletKey]);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [voiceLanguage, setVoiceLanguage] = useState('en-IN');
  const seenReady = useRef(new Set<string>());
  const seenBells = useRef(new Map<string, number>());
  const initialized = useRef(false);
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') state.reload(); }, 5000);
    const onVisible = () => { if (document.visibilityState === 'visible') state.reload(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [state.reload]);
  const orders: DisplayOrder[] = (() => {
    const grouped = new Map<string, DisplayOrder>();
    for (const ticket of state.data || []) {
      if (['CANCELLED', 'SERVED'].includes(ticket.status)) continue;
      for (const line of ticket.items) {
        if (line.order_item_cancelled || Number(line.active_quantity ?? line.quantity) <= 0) continue;
        const id = line.serving_order || ticket.order_id;
        let order = grouped.get(id);
        if (!order) {
          order = { id, orderNumber: line.serving_number || ticket.order_number, tableName: line.serving_table || ticket.table_name, tableSection: line.serving_section || ticket.table_section, serviceMode: ticket.service_mode, outlets: [], lines: [], stage: 'QUEUED', ready: true, createdAt: ticket.created_at };
          grouped.set(id, order);
        }
        const outletName = outletNames.get(ticket.outlet_id) || 'Outlet';
        if (!order.outlets.includes(outletName)) order.outlets.push(outletName);
        if (Number(ticket.ready_announcement_seq) > 0) order.readyAnnouncement = outletName;
        const stage: DisplayStage = line.ready || ticket.status === 'READY' ? 'READY' : ticket.status === 'PREPARING' ? 'PREPARING' : 'QUEUED';
        order.lines.push({ ...line, kotId: ticket.id, kotNumber: ticket.kot_number, outletName, tableName: line.serving_table || ticket.table_name, tableSection: line.serving_section || ticket.table_section, serviceMode: ticket.service_mode, orderNumber: line.serving_number || ticket.order_number, stage });
        if (stage !== 'READY') order.ready = false;
        if (stage === 'PREPARING') order.stage = 'PREPARING';
        else if (stage === 'READY' && order.stage === 'QUEUED') order.stage = 'PREPARING';
      }
    }
    for (const order of grouped.values()) {
      if (order.lines.length && order.lines.every(line => line.stage === 'READY')) order.stage = 'READY';
    }
    return [...grouped.values()].filter(order => order.lines.length).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  })();
  useEffect(() => {
    if (!state.data) return;
    const readyLines = state.data.flatMap(ticket => ticket.items.filter(line => line.ready && !line.order_item_cancelled && Number(line.active_quantity ?? line.quantity) > 0).map(line => ({
      key: `${ticket.id}:${line.id}`, ticket, line,
    })));
    if (!initialized.current) {
      readyLines.forEach(({ key }) => seenReady.current.add(key));
      state.data.forEach(ticket => seenBells.current.set(ticket.id, Number(ticket.ready_announcement_seq) || 0));
      initialized.current = true;
      return;
    }
    const fresh = readyLines.filter(({ key }) => !seenReady.current.has(key));
    fresh.forEach(({ key }) => seenReady.current.add(key));
    const ringing = state.data.filter(ticket => (Number(ticket.ready_announcement_seq) || 0) > (seenBells.current.get(ticket.id) || 0));
    state.data.forEach(ticket => seenBells.current.set(ticket.id, Number(ticket.ready_announcement_seq) || 0));
    if (voiceEnabled && (fresh.length || ringing.length) && 'speechSynthesis' in window) {
      const currentTickets = state.data;
      const messages = fresh.map(({ ticket, line }) => {
        const place = line.serving_table ? [line.serving_section,line.serving_table].filter(Boolean).join(', ') : ticket.table_name || label(ticket.service_mode);
        return `${place}, order ${line.serving_number || ticket.order_number}: ${line.active_quantity ?? line.quantity} ${itemName(line)} ready`;
      });
      ringing.forEach(ticket => {
        const active = ticket.items.filter(line => !line.order_item_cancelled && Number(line.active_quantity ?? line.quantity) > 0);
        for (const id of new Set(active.map(line => line.serving_order || ticket.order_id))) {
          const lines = active.filter(line => (line.serving_order || ticket.order_id) === id);
          const first = lines[0];
          const place = first.serving_table ? [first.serving_section,first.serving_table].filter(Boolean).join(', ') : ticket.table_name || label(ticket.service_mode);
          const names = lines.map(line => `${line.active_quantity ?? line.quantity} ${itemName(line)}`).join(', ');
          const orderLines = currentTickets.filter(other => !['CANCELLED', 'SERVED'].includes(other.status))
            .flatMap(other => other.items.filter(line => (line.serving_order || other.order_id) === id && !line.order_item_cancelled && Number(line.active_quantity ?? line.quantity) > 0));
          const number = first.serving_number || ticket.order_number;
          messages.push(orderLines.length && orderLines.every(line => line.ready)
            ? `${place}, order ${number}: your order is ready. Please collect it. ${names}`
            : `${place}, order ${number}: items are ready from ${outletNames.get(ticket.outlet_id) || 'the kitchen'}. The rest of this order is still being prepared. ${names}`);
        }
      });
      window.speechSynthesis.cancel();
      const announcement = new SpeechSynthesisUtterance(messages.join('. '));
      announcement.lang = voiceLanguage;
      window.speechSynthesis.speak(announcement);
    }
  }, [state.data, voiceEnabled, voiceLanguage]);
  const enableVoice = () => {
    if (!('speechSynthesis' in window)) return;
    setVoiceEnabled(value => {
      const next = !value;
      if (next) {
        window.speechSynthesis.cancel();
        const welcome = new SpeechSynthesisUtterance('Voice announcements enabled');
        welcome.lang = voiceLanguage;
        window.speechSynthesis.speak(welcome);
      } else window.speechSynthesis.cancel();
      return next;
    });
  };
  const fullscreen = () => {
    const root = document.querySelector('.app-shell');
    if (!document.fullscreenElement) void root?.requestFullscreen?.();
    else void document.exitFullscreen?.();
  };
  return <div className="page order-display-page">
    <PageHeader eyebrow="CUSTOMER ORDER DISPLAY" title="Orders at a glance." description="Live preparation and ready status for this branch. Refreshes automatically every five seconds." actions={<><Refresh onClick={state.reload} busy={state.loading} /><Button className={voiceEnabled ? 'secondary' : ''} onClick={enableVoice}>{voiceEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}{voiceEnabled ? 'Voice on' : 'Enable voice'}</Button><Button className="secondary" onClick={fullscreen}><Maximize2 size={17} />Full screen</Button></>} />
    <div className="order-display-controls"><Field label="Voice language"><select value={voiceLanguage} onChange={event => setVoiceLanguage(event.target.value)}><option value="en-IN">English (India)</option><option value="kn-IN">Kannada</option><option value="hi-IN">Hindi</option></select></Field><span className="small-text muted">Enable voice on this screen. New ready items are announced automatically; press Ring ready bell in Kitchen & KOTs to call the table again if the customer has not arrived.</span></div>
    {state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading && !state.data ? <Loading /> : orders.length ? <div className="order-display-grid">{orders.map(order => <article className={`order-display-card ${order.stage.toLowerCase()}`} key={order.id}>
      <div className="order-display-head"><div><span className="eyebrow">ORDER #{order.orderNumber}</span><h2>{order.tableName || label(order.serviceMode)}</h2>{order.tableSection && <small className="order-display-section">{order.tableSection}</small>}<small>{order.outlets.join(' · ')}{order.tableName ? ` · ${label(order.serviceMode)}` : ''}</small></div><Badge status={order.stage}>{label(order.stage)}</Badge></div>
      {order.readyAnnouncement && <div className={`order-ready-callout ${order.ready ? 'complete' : ''}`}>{order.ready ? 'Your order is ready. Please collect it.' : `Items from ${order.readyAnnouncement} are ready. Other items are still being prepared.`}</div>}
      <div className="order-display-lines">{order.lines.map((line, index) => <div className={`order-display-line ${line.stage.toLowerCase()}`} key={`${line.kotId}:${line.id}:${index}`}><span className="display-quantity">×{line.active_quantity ?? line.quantity}</span><strong>{itemName(line)}</strong><Badge status={line.stage}>{label(line.stage)}</Badge></div>)}</div>
    </article>)}</div> : <Empty title="No active orders" text="New kitchen tickets will appear here automatically. Keep this screen open for the customer display." />}
  </div>;
}

export function PrintingPage() {
  const { outletId, can } = useWorkspace(); const state = useLoad(async () => ({ jobs: await api.jobs(outletId), catalog: await api.catalog(outletId) }), [outletId]); const action = useAction(state.reload);
  const [filter, setFilter] = useState('all'); const [search, setSearch] = useState(''); const [retry, setRetry] = useState<PrintJob | null>(null); const [preview, setPreview] = useState(false);
  const jobs = state.data?.jobs || []; const printers = state.data?.catalog.printers || [];
  const visible = jobs.filter(j => (filter === 'all' || j.status === filter) && `${j.printer_name} ${j.device_key} ${j.reference || ''}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="page"><PageHeader eyebrow="FROM SCREEN TO SERVICE" title="The print desk" description="A durable queue, not a promise of paper. See every attempt and handle exceptions deliberately." actions={<><Refresh onClick={state.reload} busy={state.loading} />{can('ORDER') && <Button className="secondary" disabled={!state.data} onClick={() => setPreview(true)}><Route size={17} />Preview routing</Button>}</>} /><div className="notice info"><Printer size={20} /><div><strong>Queued is not printed.</strong><p>Jobs need a connected local print agent. “Printed” means the transport accepted the job, not that a paper sensor confirmed output. Uncertain jobs are never automatically retried.</p></div></div>{action.feedback}{state.error && <LoadError error={state.error} retry={state.reload} />}<div className="printer-grid">{printers.map(p => <section className="printer-card" key={p.id}><span className="printer-icon"><Printer size={22} /></span><div><h3>{p.name}</h3><p>{p.device_key} · {p.paper_width} mm · {p.copies} {p.copies === 1 ? 'copy' : 'copies'}</p><div className="printer-badges"><Badge status={p.enabled ? 'AVAILABLE' : 'DISABLED'}>{p.enabled ? 'Enabled' : 'Disabled'}</Badge><Badge>{label(p.document_type)}</Badge>{p.is_fallback && <Badge>Fallback</Badge>}{p.is_receipt && <Badge>Receipt</Badge>}</div><small>Agent last seen: {dateTime(p.last_seen)}</small></div>{can('PRINT_TEST') && <button className="icon-button" title={`Queue test for ${p.name}`} aria-label={`Queue test for ${p.name}`} disabled={!p.enabled || action.blocked} onClick={() => void action.run(async () => { await api.testPrinter(p.id); state.reload(); }, 'Test job queued. Check the local agent and printer for actual output.')}><Send size={18} /></button>}</section>)}</div>{!printers.length && !state.loading && !state.error && <Empty title="No printers configured" text="An owner or manager can add local device aliases and receipt / kitchen routes in Settings." />}<section className="card print-jobs"><div className="section-heading"><div><h2>Recent print jobs</h2><p>Last 100 jobs for this outlet</p></div><div className="search-box"><Search size={16} /><input aria-label="Search print jobs" placeholder="Printer or reference…" value={search} onChange={e => setSearch(e.target.value)} /></div></div><div className="tabs">{['all', 'PENDING', 'CLAIMED', 'PRINTED', 'FAILED', 'UNCERTAIN', 'SUPPRESSED'].map(s => <button key={s} className={filter === s ? 'active' : ''} onClick={() => setFilter(s)}>{s === 'all' ? 'All jobs' : label(s)}<span>{s === 'all' ? jobs.length : jobs.filter(j => j.status === s).length}</span></button>)}</div>{state.loading && !state.data ? <Loading /> : visible.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Job / reference</th><th>Printer</th><th>Status</th><th>Attempts</th><th>Created</th><th>Action</th></tr></thead><tbody><PaginatedRows rows={visible} columns={6} renderRow={job => <tr key={job.id}><td><strong>{job.reference || job.id.slice(0, 8)}</strong><small>{label(job.document_type || job.job_type || 'Print job')}</small>{(job.error || job.last_error) && <small className="danger-text">{job.error || job.last_error}</small>}</td><td>{job.printer_name || job.device_key || '—'}<small>{job.device_key}</small></td><td><Badge status={job.status} /></td><td>{job.attempts}</td><td>{dateTime(job.created_at)}</td><td>{can('PRINT_RETRY') && ['FAILED', 'UNCERTAIN'].includes(job.status) ? <button className="text-button" onClick={() => setRetry(job)} disabled={action.blocked}><RefreshCw size={14} />Review & retry</button> : <span className="muted">—</span>}</td></tr>} /></tbody></table></div> : <Empty title="No jobs in this view" text="Kitchen sends, bill settlements, tests and reprints create real jobs here." />}</section>{retry && <ReasonDialog title="Retry with care" text={`Job ${retry.reference || retry.id.slice(0, 8)} is ${label(retry.status).toLowerCase()}. Inspect the physical printer first. A previous attempt may already have produced paper.`} duplicate onClose={() => { setRetry(null); state.reload(); }} onConfirm={async reason => { await api.retryJob(retry.id, reason); state.reload(); }} />}{preview && state.data && <RoutingDialog catalog={state.data.catalog} onClose={() => setPreview(false)} />}</div>;
}
export function RoutingDialog({ catalog, onClose }: { catalog: Catalog; onClose: () => void }) {
  const { outletId } = useWorkspace(); const [rows, setRows] = useState([{ menuItemId: catalog.items[0]?.id || '', quantity: 1 }]); const [result, setResult] = useState<RoutingPreview>(); const action = useAction();
  return <Modal title="Check the kitchen route" subtitle="Preview where menu items will print. This does not send a ticket or create print jobs." onClose={onClose} wide noClose={action.busy}><form onSubmit={e => { e.preventDefault(); void action.run(async () => setResult(await api.preview(outletId, rows))); }}><fieldset disabled={action.blocked}>{rows.map((r, i) => <div className="routing-preview-row" key={i}><Field label={`Menu item ${i + 1}`}><select value={r.menuItemId} required onChange={e => { setResult(undefined); setRows(list => list.map((v, n) => n === i ? { ...v, menuItemId: e.target.value } : v)); }}><option value="">Select an item</option>{catalog.items.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field><Field label="Quantity"><input type="number" required min={1} step={1} value={r.quantity} onChange={e => { setResult(undefined); setRows(list => list.map((v, n) => n === i ? { ...v, quantity: Number(e.target.value) } : v)); }} /></Field><button type="button" className="icon-button" aria-label={`Remove preview row ${i + 1}`} disabled={rows.length === 1} onClick={() => { setRows(list => list.filter((_, n) => n !== i)); setResult(undefined); }}><Trash2 size={17} /></button></div>)}<button className="text-button" type="button" onClick={() => { setRows(r => [...r, { menuItemId: '', quantity: 1 }]); setResult(undefined); }}><Plus size={16} />Add another item</button></fieldset>{action.feedback}<div className="modal-actions"><Button busy={action.busy} disabled={action.blocked || !catalog.items.length}><FileSearch size={17} />Preview routing</Button></div></form>{result && <div className="route-results"><h3>Server routing result</h3>{result.groups.map((g, i) => <section className="route-group" key={i}><h4><Printer size={17} />{typeof g.printer === 'string' ? g.printer : g.printer.name}</h4>{g.items.map((item, n) => <div key={n}><span>{item.name || catalog.items.find(m => m.id === (item.menuItemId || item.menu_item_id))?.name || 'Menu item'}</span><strong>× {item.quantity}</strong></div>)}</section>)}{result.unmapped.length > 0 ? <div className="notice error"><div><strong>{result.unmapped.length} item(s) have no route</strong><p>{result.unmapped.map(m => typeof m === 'string' ? catalog.items.find(i => i.id === m)?.name || m : m.name).join(', ')}</p><p>Configure category routing or an enabled kitchen fallback before sending.</p></div></div> : <div className="notice success"><Check size={18} />All preview items have a route. No print job was created.</div>}</div>}</Modal>;
}
