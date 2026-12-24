import { matchesReport, reportPages } from './reportSearch';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiErrorDetails, Button, Field, Modal, PaginatedRows, ValidationIssues } from './ui';
import { platformRequest } from './Platform';

export type Property = { id: string; name: string; slug: string };
type Account = { id: string; username: string; name: string; role: string; active: boolean };
type Entry = { id: string; action: string; restaurant: string | null; operator_email: string; reason: string; changed_at: string };
type Details = { name: string; address: string; phone: string; tax_number: string; branch_count: number; outlet_count: number; user_count: number };
type Contact = { email: string; phone: string };
type ResetCounts = { coverPasses?: number; coverRedemptions?: number; businessDays: number; openBusinessDays: number; businessDayEvents: number; from: string; to: string; orders: number; bills: number; payments: number; kots: number; printJobs: number; transactionAuditEntries: number; qrRequests: number; qrRequestLines: number; inventory_purchase_orders: number; inventory_purchase_order_lines: number; inventory_receipts: number; inventory_purchase_returns: number; inventory_purchase_return_lines: number; inventory_consumptions: number; inventory_consumption_lines: number; bar_entries: number; inventory_movements: number; reset?: boolean; message?: string };

function todayDate() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }

function useData<T>(initial: T) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try { await task(); }
    catch (failure) { setError(failure instanceof Error ? failure : new Error('Request failed.')); }
    finally { setBusy(false); }
  }
  return { value, setValue, error, busy, run };
}

function Feedback({ error, busy }: { error?: Error; busy: boolean }) {
  return error ? <div className="notice error" role="alert"><div><p>{error.message}</p><ValidationIssues error={error} /><ApiErrorDetails error={error} /></div></div> : busy ? <p role="status">Loading…</p> : null;
}

export function PropertyPicker({ properties, value, onChange, all = false }: {
  properties: Property[]; value: string; onChange: (value: string) => void; all?: boolean;
}) {
  return <Field label="Property"><select value={value} onChange={event => onChange(event.target.value)}>
    <option value="">{all ? 'All properties' : 'Select a property'}</option>
    {properties.map(property => <option key={property.id} value={property.id}>{property.name} ({property.slug})</option>)}
  </select></Field>;
}

export function Accounts({ properties, token }: { properties: Property[]; token: string }) {
  const [property, setProperty] = useState('');
  const [search, setSearch] = useState('');
  const [target, setTarget] = useState<Account>();
  const [operation, setOperation] = useState('username');
  const [temporary, setTemporary] = useState('');
  const [history, setHistory] = useState<Entry[]>();
  const data = useData<Account[]>([]);
  const path = '/tenants/' + property + '/accounts';
  const load = async (id: string) => {
    data.setValue([]);
    if (id) data.setValue(await platformRequest<Account[]>('/tenants/' + id + '/accounts', token));
  };
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target) return;
    const values = new FormData(event.currentTarget);
    const change = operation === 'username' ? { username: values.get('username') }
      : operation === 'reset' ? { resetPassword: true } : { active: !target.active };
    void data.run(async () => {
      const result = await platformRequest<{ temporaryPassword?: string }>(path + '/' + target.id, token, 'PUT', {
        ...change, reason: values.get('reason'),
      });
      setTemporary(result.temporaryPassword || '');
      setTarget(undefined);
      await load(property);
    });
  }
  const rows = data.value.filter(row => (row.name + ' ' + row.username).toLowerCase().includes(search.toLowerCase()));
  return <section className="card">
    <div className="platform-filters">
      <PropertyPicker properties={properties} value={property} onChange={id => { setProperty(id); void data.run(() => load(id)); }} />
      <Field label="Search accounts"><input value={search} onChange={event => setSearch(event.target.value)} /></Field>
    </div>
    <Feedback {...data} />
    <div className="table-scroll"><table className="data-table">
      <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody><PaginatedRows rows={rows} columns={5} renderRow={row => <tr key={row.id}><td>{row.name}</td><td>{row.username}</td><td>{row.role}</td>
        <td><span className={'badge ' + (row.active ? 'available' : 'disabled')}>{row.active ? 'Active' : 'Disabled'}</span></td>
        <td className="platform-row-actions">
          <Button className="secondary" disabled={data.busy} onClick={() => { setOperation('username'); setTarget(row); }}>Manage</Button>
          <Button className="subtle" disabled={data.busy} onClick={() => void data.run(async () => {
            setHistory(await platformRequest<Entry[]>('/audit?tenant=' + property + '&subject=' + row.id, token));
          })}>History</Button>
        </td></tr>} /></tbody>
    </table></div>
    {!rows.length && !data.busy && <p className="platform-empty">{property ? 'No matching accounts.' : 'Select a property to view its accounts.'}</p>}
    {target && <Modal title="Manage login account" subtitle={target.username} onClose={() => setTarget(undefined)} noClose={data.busy}>
      <form onSubmit={save}>
        <Field label="Action"><select value={operation} onChange={event => setOperation(event.target.value)}>
          <option value="username">Change username</option><option value="reset">Reset password</option>
          <option value="status">{target.active ? 'Disable' : 'Enable'} account</option>
        </select></Field>
        {operation === 'username' && <Field label="Username"><input name="username" type="email" defaultValue={target.username} required /></Field>}
        <Field label="Reason"><textarea name="reason" required maxLength={500} /></Field>
        {data.error && <Feedback error={data.error} busy={false} />}
        <Button busy={data.busy}>Save account change</Button>
      </form>
    </Modal>}
    {history && <Modal title="Credential history" onClose={() => setHistory(undefined)} wide><AuditTable entries={history} /></Modal>}
    {temporary && <Modal title="Temporary password" onClose={() => setTemporary('')}>
      <p>Share this password securely with the account holder. It appears only here.</p>
      <Field label="Temporary password"><input value={temporary} readOnly onFocus={event => event.target.select()} /></Field>
      <Button onClick={() => setTemporary('')}>Done</Button>
    </Modal>}
  </section>;
}

function AuditTable({ entries }: { entries: Entry[] }) {
  return <><div className="table-scroll"><table className="data-table compact-records searchable-records">
    <thead><tr><th>Time</th><th>Property</th><th>Operator</th><th>Action</th><th>Reason</th></tr></thead>
    <tbody><PaginatedRows rows={entries} columns={5} renderRow={entry => <tr key={entry.id}><td data-label="Time">{new Date(entry.changed_at).toLocaleString()}</td>
      <td data-label="Property">{entry.restaurant || 'Platform'}</td><td data-label="Operator">{entry.operator_email}</td><td data-label="Action">{entry.action.replaceAll('_', ' ')}</td><td data-label="Reason">{entry.reason}</td>
    </tr>} /></tbody></table></div>{!entries.length && <p className="platform-empty">No matching events.</p>}</>;
}

export function Audit({ properties, token }: { properties: Property[]; token: string }) {
  const [property, setProperty] = useState('');
  const [search, setSearch] = useState('');
  const data = useData<Entry[]>([]);
  useEffect(() => {
    let active = true;
    data.setValue([]);
    void data.run(async () => {
      const rows = await reportPages(offset => platformRequest<Entry[]>('/audit?offset=' + offset + (property ? '&tenant=' + property : ''), token), 200, () => !active);
      if (active) data.setValue(rows);
    });
    return () => { active = false; };
  }, [token, property]);
  const entries = data.value.filter(entry => matchesReport(search, entry.action, entry.operator_email, entry.reason, entry.restaurant || 'Platform', new Date(entry.changed_at).toLocaleString()));
  function download() {
    const quote = (cell: string) => '"' + (/^[\s]*[=+\-@]/.test(cell) ? "'" : '') + cell.replaceAll('"', '""') + '"';
    const csv = [['Time', 'Property', 'Operator', 'Action', 'Reason'], ...entries.map(entry =>
      [entry.changed_at, entry.restaurant || 'Platform', entry.operator_email, entry.action, entry.reason])]
      .map(row => row.map(quote).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'platform-audit.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <section className="card">
    <div className="platform-filters">
      <PropertyPicker properties={properties} value={property} onChange={setProperty} all />
      <Field label="Search audit results"><input value={search} onChange={event => setSearch(event.target.value)} /></Field>
      <Button className="secondary" disabled={!entries.length || data.busy} onClick={download}>Export CSV</Button>
    </div>
    <Feedback {...data} /><AuditTable key={search} entries={entries} />
  </section>;
}

export function PropertyDetails({ property, token, onClose, onSaved }: {
  property: Property; token: string; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const data = useData<Details | null>(null);
  const transaction = useData<ResetCounts | null>(null);
  const [from, setFrom] = useState(todayDate);
  const [to, setTo] = useState(todayDate);
  const [resetReason, setResetReason] = useState('');
  const [confirmSlug, setConfirmSlug] = useState('');
  const [numberReason, setNumberReason] = useState('');
  const [numberConfirmSlug, setNumberConfirmSlug] = useState('');
  const [numberBusy, setNumberBusy] = useState(false);
  const [numberError, setNumberError] = useState<Error>();
  const [numberMessage, setNumberMessage] = useState('');
  const path = '/tenants/' + property.id + '/profile';
  useEffect(() => { void data.run(async () => data.setValue(await platformRequest<Details>(path, token))); }, [token, path]);
  async function previewTransactions(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void transaction.run(async () => transaction.setValue(await platformRequest<ResetCounts>(`/tenants/${property.id}/transactions/reset-preview?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, token)));
  }
  function resetTransactions(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (confirmSlug !== property.slug || !transaction.value || transaction.value.from !== from || transaction.value.to !== to) return;
    void transaction.run(async () => {
      const result = await platformRequest<ResetCounts>(`/tenants/${property.id}/transactions/reset`, token, 'POST', { from, to, reason: resetReason, confirmSlug });
      transaction.setValue(result); setResetReason(''); setConfirmSlug('');
    });
  }
  function resetNumbers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (numberConfirmSlug !== property.slug) return;
    setNumberBusy(true); setNumberError(undefined); setNumberMessage('');
    void platformRequest<{ message: string }>(`/tenants/${property.id}/numbering/reset`, token, 'POST', { reason: numberReason, confirmSlug: numberConfirmSlug })
      .then(result => { setNumberMessage(result.message); setNumberReason(''); setNumberConfirmSlug(''); })
      .catch(error => setNumberError(error instanceof Error ? error : new Error('Could not reset numbering.')))
      .finally(() => setNumberBusy(false));
  }
  return <Modal title="Property details" subtitle={property.slug} onClose={onClose} noClose={data.busy} wide>
    <Feedback {...data} />{data.value && <form onSubmit={event => {
      event.preventDefault();
      const fields = Object.fromEntries(new FormData(event.currentTarget));
      void data.run(async () => { await platformRequest(path, token, 'PUT', fields); await onSaved(); onClose(); });
    }}>
      <p className="platform-counts">{data.value.branch_count} branches · {data.value.outlet_count} outlets · {data.value.user_count} accounts</p>
      <div className="form-grid">
        <Field label="Name"><input name="name" defaultValue={data.value.name} required maxLength={160} /></Field>
        <Field label="Phone"><input name="phone" type="tel" defaultValue={data.value.phone} maxLength={40} /></Field>
        <Field label="Tax number"><input name="taxNumber" defaultValue={data.value.tax_number} maxLength={80} /></Field>
      </div>
      <Field label="Receipt address"><textarea name="address" defaultValue={data.value.address} maxLength={500} /></Field>
      <Button busy={data.busy}>Save property details</Button>
    </form>}
    {data.value && <>
      <section className="card platform-reset-section">
        <h2>Start a new bill and KOT number series</h2>
        <p>Next branch bill numbers and outlet KOT numbers will start at 1. Existing records and their numbers stay unchanged. This does not reset order numbers.</p>
        {numberMessage && <p className="notice success" role="status">{numberMessage}</p>}
        {numberError && <Feedback error={numberError} busy={numberBusy} />}
        <form onSubmit={resetNumbers}>
          <Field label="Reason"><input value={numberReason} onChange={event => setNumberReason(event.target.value)} required maxLength={400} /></Field>
          <Field label="Confirm Property ID" hint={`Type ${property.slug} to confirm.`}><input value={numberConfirmSlug} onChange={event => setNumberConfirmSlug(event.target.value)} required autoComplete="off" /></Field>
          <Button className="danger" busy={numberBusy} disabled={numberConfirmSlug !== property.slug}>Start new number series</Button>
        </form>
      </section>
      <section className="card platform-reset-section">
        <h2>Reset transactions for selected dates</h2>
        <p>Across all branches of this restaurant, this removes day starts, manual and automatic closures, their audit entries and queued closing reports for the selected business dates. Branch settings, closing times, email addresses and master records stay unchanged.</p>
        <p>Permanently deletes orders created on these business dates and their linked bills, payments, KOTs, QR requests, print jobs, and transaction audit entries such as bill changes. It also removes QR requests without an order (including pending and rejected requests) by request date. Inventory uses each branch's recorded business dates. It deletes dated inventory purchases, receipts, supplier returns, consumption records, stock movements, bar issues, returns, counter drafts, day-end counts and linked bar audit entries. If a selected purchase order has receipts or returns on other dates, those linked records are deleted too. Item, recipe, supplier, location, out-of-range QR, and platform administration history remain; on-hand stock is recalculated from the remaining movements.</p>
        <form onSubmit={previewTransactions}>
          <div className="form-grid">
            <Field label="Business date from"><input type="date" value={from} onChange={event => { setFrom(event.target.value); transaction.setValue(null); }} required /></Field>
            <Field label="Business date to"><input type="date" value={to} min={from} onChange={event => { setTo(event.target.value); transaction.setValue(null); }} required /></Field>
          </div>
          <Button className="secondary" busy={transaction.busy} disabled={!from || !to || from > to}>Preview records</Button>
        </form>
        <Feedback error={transaction.error} busy={transaction.busy} />
        {transaction.value && <>
          <div className="platform-counts" role="status">
            {transaction.value.businessDays} business days ({transaction.value.openBusinessDays} unclosed), {transaction.value.businessDayEvents} day audit entries.
            {' '}{transaction.value.reset ? 'Deleted for' : 'Preview for'} {transaction.value.from} to {transaction.value.to}: {transaction.value.orders} orders · {transaction.value.bills} bills · {transaction.value.payments} payments · {transaction.value.kots} KOTs · {transaction.value.transactionAuditEntries} linked transaction audit entries · {transaction.value.qrRequests} QR requests ({transaction.value.qrRequestLines} items) · {transaction.value.printJobs} print jobs · {transaction.value.inventory_purchase_orders} purchase orders ({transaction.value.inventory_purchase_order_lines} lines) · {transaction.value.inventory_receipts} receipts · {transaction.value.inventory_purchase_returns} supplier returns ({transaction.value.inventory_purchase_return_lines} lines) · {transaction.value.inventory_consumptions} consumption records ({transaction.value.inventory_consumption_lines} lines) · {transaction.value.inventory_movements} stock movements · {transaction.value.bar_entries} bar entries (including drafts)</div>
          {!!(transaction.value.coverPasses || transaction.value.coverRedemptions) && <p className="notice warning">
            {transaction.value.reset ? 'Removed' : 'This will remove'} {transaction.value.coverPasses} cover passes and {transaction.value.coverRedemptions} redemptions. Passes linked to bills outside the reset are retained.
          </p>}
          {transaction.value.openBusinessDays > 0 && <p className="notice warning">{transaction.value.reset ? 'Selected open days were removed. Start a new business day before posting transactions in those branches.' : 'This includes open business days. Affected branches will stop accepting transactions until staff start a day again.'}</p>}
          {transaction.value.reset && <p className="notice success">The selected business day history, POS and inventory transactions and their linked operational audit entries were deleted. Setup and platform administration history were preserved, and on-hand stock now reflects the remaining movements.</p>}
          {!transaction.value.reset && <form onSubmit={resetTransactions}>
            <Field label="Reason"><input value={resetReason} onChange={event => setResetReason(event.target.value)} required maxLength={400} /></Field>
            <Field label="Confirm Property ID" hint={`Type ${property.slug} to confirm permanent deletion.`}><input value={confirmSlug} onChange={event => setConfirmSlug(event.target.value)} required autoComplete="off" /></Field>
            <Button className="danger" busy={transaction.busy} disabled={confirmSlug !== property.slug || !resetReason.trim()}>Delete transactions and day history</Button>
          </form>}
        </>}
      </section>
    </>}
  </Modal>;
}

export function PlatformContact({ token, onClose }: { token: string; onClose: () => void }) {
  const data = useData<Contact | null>(null);
  useEffect(() => { void data.run(async () => data.setValue(await platformRequest<Contact>('/contact', token))); }, [token]);
  return <Modal title="Platform contact" onClose={onClose} noClose={data.busy}>
    <Feedback {...data} />{data.value && <form onSubmit={event => {
      event.preventDefault();
      const fields = Object.fromEntries(new FormData(event.currentTarget));
      void data.run(async () => { await platformRequest('/contact', token, 'PUT', fields); onClose(); });
    }}>
      <Field label="Support email"><input name="email" type="email" defaultValue={data.value.email} required /></Field>
      <Field label="Support phone"><input name="phone" type="tel" defaultValue={data.value.phone} required /></Field>
      <Button busy={data.busy}>Save contact</Button>
    </form>}
  </Modal>;
}
