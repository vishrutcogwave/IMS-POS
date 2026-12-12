import { useEffect, useState, type FormEvent } from 'react';
import { ClipboardList, LogOut, Store, UserRoundCog } from 'lucide-react';
import { ApiErrorDetails, Button, Field, Modal, ValidationIssues } from './ui';
import { ApiError } from './api';
import { Brand } from './Brand';
import { Accounts, Audit, PlatformContact, PropertyDetails, type Property } from './PlatformOperations';

type Subscription = {
  id: string;
  slug: string;
  name: string;
  plan: string;
  status: 'ACTIVE' | 'TRIAL' | 'SUSPENDED';
  expires_at: string | null;
  starts_on: string | null;
  max_branches: number | null;
  max_users: number | null;
  is_demo: boolean;
  inventory_enabled: boolean;
  kds_enabled: boolean;
  qr_ordering_enabled: boolean;
  access_status: string;
};
type History = { id: number; operator_email: string; changed_at: string; reason: string; new_value: Pick<Subscription, 'plan' | 'status' | 'inventory_enabled' | 'kds_enabled' | 'qr_ordering_enabled'> };

const indiaTimeZone = 'Asia/Kolkata';
const indiaDateTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: indiaTimeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function indiaExpiryFields(expiresAt: string | null) {
  if (!expiresAt) return { date: '', time: '23:59' };
  const parts = Object.fromEntries(indiaDateTime.formatToParts(new Date(expiresAt)).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export async function platformRequest<T>(path: string, token = '', method = 'GET', body?: object): Promise<T> {
  let response: Response;
  try {
    response = await fetch('/api/platform' + path, {
      method,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
    });
  } catch {
    throw new ApiError(`The server could not be reached for ${method} /platform${path}.`, 0, 'NETWORK_ERROR', undefined, {}, method, '/platform' + path);
  }
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new ApiError(error.message || 'The platform request failed.', response.status, error.code, error.requestId, error.fieldErrors, method, '/platform' + path);
  }
  return response.json() as Promise<T>;
}

export default function Platform({ token, onSignOut }: { token: string; onSignOut: () => void }) {
  const [restaurants, setRestaurants] = useState<Subscription[]>([]);
  const [selected, setSelected] = useState<Subscription>();
  const [history, setHistory] = useState<History[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [page, setPage] = useState<'stores' | 'accounts' | 'audit'>('stores');
  const [details, setDetails] = useState<Property>();
  const [paymentQrRestaurant, setPaymentQrRestaurant] = useState<Subscription>();
  const [deleting, setDeleting] = useState<Subscription>();
  const [confirmation, setConfirmation] = useState('');
  const [contact, setContact] = useState(false);
  const [statusFilter, setStatusFilter] = useState('');
  const [samplesOnly, setSamplesOnly] = useState(false);
  const [tablePage, setTablePage] = useState(0);
  const refresh = async () => setRestaurants(await platformRequest<Subscription[]>('/tenants', token));

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    setMessage('');
    try { await operation(); }
    catch (failure) { setError(failure instanceof Error ? failure : new Error('Try again.')); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    void run(refresh);
  }, [token]);

  function provision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    const payload = {
      businessName: String(fields.businessName || '').trim(),
      slug: String(fields.slug || '').trim().toLowerCase(),
      name: String(fields.name || '').trim(),
      email: String(fields.email || '').trim().toLowerCase(),
      password: String(fields.password || ''),
      maxBranches: Number(fields.maxBranches),
      maxUsers: Number(fields.maxUsers),
      startsOn: fields.startsOn ? String(fields.startsOn).trim() : null,
      endsOn: fields.endsOn ? String(fields.endsOn).trim() : null,
      inventoryEnabled: fields.inventoryEnabled === 'on',
      kdsEnabled: fields.kdsEnabled === 'on',
      qrOrderingEnabled: fields.qrOrderingEnabled === 'on',
    };
    void run(async () => {
      await platformRequest('/tenants', token, 'POST', payload);
      setRestaurants(await platformRequest<Subscription[]>('/tenants', token));
      setCreating(false);
      setMessage('Restaurant created.');
    });
  }

  function deleteRestaurant(event: FormEvent<HTMLFormElement>, restaurant: Subscription) {
    event.preventDefault();
    if (confirmation !== restaurant.slug || busy) return;
    void run(async () => {
      await platformRequest('/tenants/' + restaurant.id, token, 'DELETE', { confirmSlug: confirmation });
      setRestaurants(current => current.filter(item => item.id !== restaurant.id));
      if (selected?.id === restaurant.id) setSelected(undefined);
      if (details?.id === restaurant.id) setDetails(undefined);
      setDeleting(undefined);
      setMessage(restaurant.name + ' was permanently deleted.');
    });
  }

  function show(restaurant: Subscription) {
    setSelected(restaurant);
    setHistory([]);
    void run(async () => setHistory(await platformRequest<History[]>('/tenants/' + restaurant.id + '/history', token)));
  }

  function save(event: FormEvent<HTMLFormElement>, restaurant: Subscription) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const expiry = String(form.get('expiry') || '');
    const time = String(form.get('time') || '');
    const previousExpiry = indiaExpiryFields(restaurant.expires_at);
    const path = '/tenants/' + restaurant.id;
    void run(async () => {
      await platformRequest(path, token, 'PUT', {
        plan: form.get('plan'),
        status: form.get('status'),
        startsOn: form.get('start') || null,
        maxBranches: form.get('maxBranches') ? Number(form.get('maxBranches')) : null,
        maxUsers: form.get('maxUsers') ? Number(form.get('maxUsers')) : null,
        inventoryEnabled: form.get('inventoryEnabled') === 'on',
        kdsEnabled: form.get('kdsEnabled') === 'on',
        qrOrderingEnabled: form.get('qrOrderingEnabled') === 'on',
        expiresAt: expiry && time
          ? expiry === previousExpiry.date && time === previousExpiry.time
            ? restaurant.expires_at
            : new Date(`${expiry}T${time}:00+05:30`).toISOString()
          : null,
        reason: form.get('reason'),
      });
      const updated = await platformRequest<Subscription[]>('/tenants', token);
      setRestaurants(updated);
      setSelected(updated.find(item => item.id === restaurant.id));
      setHistory(await platformRequest<History[]>(path + '/history', token));
      setMessage('Restaurant settings saved.');
    });
  }

  const visible = restaurants.filter(row => (!samplesOnly || row.is_demo) && (!statusFilter || row.access_status === statusFilter) &&
    (row.name + ' ' + row.slug).toLowerCase().includes(query.trim().toLowerCase()));
  const pages = Math.max(1, Math.ceil(visible.length / 10));
  const currentPage = Math.min(tablePage, pages - 1);
  const tabs = [
    { id: 'stores', label: 'Stores', icon: Store },
    { id: 'accounts', label: 'Store Accounts', icon: UserRoundCog },
    { id: 'audit', label: 'Audit Log', icon: ClipboardList },
  ] as const;

  return <div className="platform-shell">
    <aside className="platform-sidebar">
      <div className="platform-brand"><Brand /></div>
      <nav aria-label="Platform administration">
        {tabs.map(({ id, label, icon: Icon }) => <button key={id} type="button" className={page === id ? 'active' : ''}
          aria-current={page === id ? 'page' : undefined} onClick={() => { setPage(id); setError(undefined); setMessage(''); }}>
          <Icon size={19} />{label}
        </button>)}
      </nav>
      <Button className="subtle platform-signout" disabled={busy} onClick={() => void run(async () => {
        try { await platformRequest('/logout', token, 'POST', {}); }
        finally { onSignOut(); }
      })}><LogOut size={17} />Sign out</Button>
    </aside>
    <main className="page platform-page">
      <header className="page-heading">
        <div><div className="eyebrow">Platform administration</div><h1>{tabs.find(tab => tab.id === page)?.label}</h1></div>
        {page === 'stores' && <Button className="secondary" onClick={() => setContact(true)}>Platform contact</Button>}
      </header>
    {error && !deleting && <div className="notice error" role="alert"><div><p>{error.message}</p><ValidationIssues error={error} /><ApiErrorDetails error={error} /></div></div>}
    {message && <p className="notice success" role="status">{message}</p>}
    {page === 'accounts' && <Accounts properties={restaurants} token={token} />}
    {page === 'audit' && <Audit properties={restaurants} token={token} />}
    {contact && <PlatformContact token={token} onClose={() => setContact(false)} />}
    {details && <PropertyDetails property={details} token={token} onClose={() => setDetails(undefined)} onSaved={refresh} />}
    {paymentQrRestaurant && <PaymentQrEditor property={paymentQrRestaurant} token={token} onClose={() => setPaymentQrRestaurant(undefined)} />}
    {deleting && <Modal title="Permanently delete restaurant?" onClose={() => setDeleting(undefined)} noClose={busy}>
      <form onSubmit={event => deleteRestaurant(event, deleting)}>
        <p>This deletes {deleting.name} and all of its data, including branches, users, orders, bills, and print jobs. This action cannot be undone.</p>
        <Field label="Confirm Property ID" hint={`Type ${deleting.slug} to confirm.`}>
          <input value={confirmation} onChange={event => setConfirmation(event.target.value)}
            required autoComplete="off" disabled={busy} />
        </Field>
        {error && <div className="notice error" role="alert"><div><p>{error.message}</p><ValidationIssues error={error} /><ApiErrorDetails error={error} /></div></div>}
        <div className="modal-actions">
          <Button type="button" className="subtle" disabled={busy} onClick={() => setDeleting(undefined)}>Keep restaurant</Button>
          <Button className="danger" busy={busy} disabled={confirmation !== deleting.slug}>Delete permanently</Button>
        </div>
      </form>
    </Modal>}
    {page === 'stores' && <>
      <div className="platform-metrics">
        <div className="card"><span>Registered stores</span><strong>{restaurants.length}</strong></div>
        <div className="card"><span>Active stores</span><strong>{restaurants.filter(row => row.access_status === 'ACTIVE').length}</strong></div>
        <div className="card"><span>Trials</span><strong>{restaurants.filter(row => row.access_status === 'TRIAL').length}</strong></div>
        <div className="card"><span>Expired or suspended</span><strong>{restaurants.filter(row => ['EXPIRED', 'SUSPENDED'].includes(row.access_status)).length}</strong></div>
      </div>
      <section className="card">
        <div className="section-heading"><h2>Restaurants</h2>
          <Button className="secondary" disabled={busy} onClick={() => setCreating(!creating)}>
            {creating ? 'Close form' : 'Add restaurant'}
          </Button>
        </div>
        {creating && <form onSubmit={provision}>
          <div className="form-grid">
            <Field label="Restaurant name" error={error instanceof ApiError ? error.fieldErrors.businessName : undefined}><input name="businessName" required maxLength={160} /></Field>
            <Field label="Property ID" hint="Use 3–64 letters, numbers or hyphens. Start and end with a letter or number." error={error instanceof ApiError ? error.fieldErrors.slug : undefined}><input name="slug" required minLength={3} maxLength={64} pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{1,62}[a-zA-Z0-9]" title="Use 3–64 letters, numbers or hyphens, starting and ending with a letter or number." /></Field>
            <Field label="Owner name" error={error instanceof ApiError ? error.fieldErrors.name : undefined}><input name="name" required maxLength={120} /></Field>
            <Field label="Owner email" error={error instanceof ApiError ? error.fieldErrors.email : undefined}><input name="email" type="email" required /></Field>
            <Field label="Initial owner password" error={error instanceof ApiError ? error.fieldErrors.password : undefined}><input name="password" type="password" autoComplete="new-password" minLength={8} maxLength={72} required /></Field>
            <Field label="Allowed branches" hint="Includes the main branch." error={error instanceof ApiError ? error.fieldErrors.maxBranches : undefined}>
              <input name="maxBranches" type="number" min={1} max={1000} step={1} required />
            </Field>
            <Field label="Allowed users" hint="Includes the owner and other login accounts." error={error instanceof ApiError ? error.fieldErrors.maxUsers : undefined}>
              <input name="maxUsers" type="number" min={1} max={10000} step={1} required />
            </Field>
            <label className="check-field platform-feature-toggle"><input name="inventoryEnabled" type="checkbox" /> Enable Inventory, Purchases & Consumption</label>
            <label className="check-field platform-feature-toggle"><input name="kdsEnabled" type="checkbox" /> Enable KDS (Kitchen & KOTs and Order Display)</label>
            <label className="check-field platform-feature-toggle"><input name="qrOrderingEnabled" type="checkbox" /> Enable QR Table Ordering</label>
          </div>
          <div className="form-grid">
            <Field label="Subscription start date (IST)" error={error instanceof ApiError ? error.fieldErrors.startsOn : undefined}>
              <input name="startsOn" type="date" defaultValue={new Date().toISOString().slice(0, 10)} required />
            </Field>
            <Field label="Subscription end date (IST)" hint="Access is available through the end of this date." error={error instanceof ApiError ? error.fieldErrors.endsOn : undefined}>
              <input name="endsOn" type="date" defaultValue={new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)} required />
            </Field>
          </div>
          <Button busy={busy}>Create restaurant</Button>
          <div className="section-divider" />
        </form>}
        <div className="platform-filters">
          <label className="check-field"><input type="checkbox" checked={samplesOnly}
            onChange={event => { setSamplesOnly(event.target.checked); setTablePage(0); }} /> Sample restaurants only</label>
          <Field label="Search restaurants"><input value={query} onChange={event => { setQuery(event.target.value); setTablePage(0); }} /></Field>
          <Field label="Filter by status"><select value={statusFilter} onChange={event => { setStatusFilter(event.target.value); setTablePage(0); }}>
            <option value="">All statuses</option>{['ACTIVE', 'TRIAL', 'SCHEDULED', 'EXPIRED', 'SUSPENDED'].map(status => <option key={status}>{status}</option>)}
          </select></Field>
        </div>
        <div className="table-scroll"><table className="data-table">
          <thead><tr><th>Restaurant</th><th>Plan</th><th>Access</th><th>Inventory module</th><th>KDS module</th><th>QR ordering</th><th>Limits</th><th>Subscription dates</th><th>Action</th></tr></thead>
          <tbody>{visible.slice(currentPage * 10, (currentPage + 1) * 10).map(row => <tr key={row.id}>
            <td><strong>{row.name}</strong><small>{row.slug}{row.is_demo ? ' · Sample' : ''}</small></td><td>{row.plan}</td>
            <td>{row.access_status}</td><td>{row.inventory_enabled ? 'Enabled' : 'Disabled'}</td><td>{row.kds_enabled ? 'Enabled' : 'Disabled'}</td><td>{row.qr_ordering_enabled ? 'Enabled' : 'Disabled'}</td><td>Branches: {row.max_branches ?? 'Unlimited'}<br />Users: {row.max_users ?? 'Unlimited'}</td><td><div>{row.starts_on ? 'Starts ' + row.starts_on : 'No start date'}</div>
              <div>{row.expires_at ? 'Expires ' + indiaDateTime.format(new Date(row.expires_at)) + ' IST' : 'No expiry'}</div></td>
            <td className="platform-row-actions"><Button className="secondary" disabled={busy} onClick={() => show(row)}>Subscription</Button><Button className="subtle" disabled={busy} onClick={() => setDetails(row)}>Details</Button><Button className="subtle" disabled={busy} onClick={() => setPaymentQrRestaurant(row)}>Payment QR</Button>
              <Button className="subtle" disabled={busy} onClick={() => { setError(undefined); setConfirmation(''); setDeleting(row); }}>Delete</Button></td>
          </tr>)}</tbody>
        </table></div>
        {pages > 1 && <div className="pagination">
          <span>Page {currentPage + 1} of {pages}</span><div>
            <Button className="secondary" disabled={!currentPage} onClick={() => setTablePage(currentPage - 1)}>Previous</Button>
            <Button className="secondary" disabled={currentPage + 1 >= pages} onClick={() => setTablePage(currentPage + 1)}>Next</Button>
          </div>
        </div>}
        {!visible.length && <p className="muted">No restaurants found.</p>}
      </section>
      {selected && <section className="card platform-editor">
        <h2>{selected.name}</h2>
        <form key={JSON.stringify(selected) + history[0]?.id} onSubmit={event => save(event, selected)}>
          <div className="form-grid">
            <Field label="Plan"><input name="plan" defaultValue={selected.plan} required maxLength={80} /></Field>
            <Field label="Status"><select name="status" defaultValue={selected.status}>
              <option value="ACTIVE">Active</option><option value="TRIAL">Trial</option><option value="SUSPENDED">Deactivated</option>
            </select></Field>
            <Field label="Start date (IST)"><input name="start" type="date" defaultValue={selected.starts_on || ''} /></Field>
            <Field label="Branch limit"><input name="maxBranches" type="number" min={1} max={1000} defaultValue={selected.max_branches ?? ''} placeholder="Unlimited" /></Field>
            <Field label="User limit"><input name="maxUsers" type="number" min={1} max={10000} defaultValue={selected.max_users ?? ''} placeholder="Unlimited" /></Field>
            <label className="check-field platform-feature-toggle"><input name="inventoryEnabled" type="checkbox" defaultChecked={selected.inventory_enabled} /> Enable Inventory, Purchases & Consumption</label>
            <label className="check-field platform-feature-toggle"><input name="kdsEnabled" type="checkbox" defaultChecked={selected.kds_enabled} /> Enable KDS (Kitchen & KOTs and Order Display)</label>
            <label className="check-field platform-feature-toggle"><input name="qrOrderingEnabled" type="checkbox" defaultChecked={selected.qr_ordering_enabled} /> Enable QR Table Ordering</label>
            <Field label="Expiry date (IST)"><input name="expiry" type="date" defaultValue={indiaExpiryFields(selected.expires_at).date} /></Field>
            <Field label="Expiry time (IST)"><input name="time" type="time" defaultValue={indiaExpiryFields(selected.expires_at).time} required /></Field>
          </div>
          <Field label="Reason for change"><textarea name="reason" required maxLength={500} /></Field>
          <Button busy={busy}>Save subscription</Button>
        </form>
        <div className="section-divider" />
        <h2>Change history</h2>
        {history.length ? <ul>{history.map(entry => <li key={entry.id}>
          <strong>{entry.new_value.plan} / {entry.new_value.status} · Inventory {entry.new_value.inventory_enabled ? 'enabled' : 'disabled'} · KDS {entry.new_value.kds_enabled ? 'enabled' : 'disabled'} · QR ordering {entry.new_value.qr_ordering_enabled ? 'enabled' : 'disabled'}</strong> {entry.reason}
          <p className="muted">{entry.operator_email} · {new Date(entry.changed_at).toLocaleString('en-IN', { timeZone: indiaTimeZone })} IST</p>
        </li>)}</ul> : <p className="muted">No changes recorded.</p>}
      </section>}
    </>}
    </main>
  </div>;
}

type PaymentQrMethod = { code: string; name: string };
function PaymentQrEditor({ property, token, onClose }: { property: Subscription; token: string; onClose: () => void }) {
  const [methods, setMethods] = useState<PaymentQrMethod[]>([]);
  const [targets, setTargets] = useState<Record<string,string>>({});
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error>();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    void platformRequest<{methods: PaymentQrMethod[]; targets: {method_code: string; target: string}[]}>(`/tenants/${property.id}/payment-qr`, token)
      .then(result => { if (!active) return; setMethods(result.methods); setTargets(Object.fromEntries(result.targets.map(row => [row.method_code,row.target]))); })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason : new Error('Could not load payment QR settings.')); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [property.id, token]);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(undefined); setSaved(false);
    try {
      await platformRequest(`/tenants/${property.id}/payment-qr`, token, 'PUT', {
        methods: methods.map(method => ({ methodCode: method.code, target: targets[method.code] || '' })),
      });
      setSaved(true);
    } catch (reason) { setError(reason instanceof Error ? reason : new Error('Could not save payment QR settings.')); }
    finally { setBusy(false); }
  }
  return <Modal title="Payment QR setup" subtitle={property.name} onClose={onClose} wide noClose={busy}>
    <p>Configure a QR destination for each payment method. The bill screen shows a QR beside that payment allocation and encodes its current amount. Cashiers still verify receipt and settle manually.</p>
    {loading ? <p>Loading payment methods…</p> : <form onSubmit={event => void save(event)}>
      <div className="platform-payment-qr-list">{methods.map(method => <section className="platform-payment-qr-row" key={method.code}>
        <h3>{method.name}</h3>
        <Field label={method.code === 'UPI' ? 'UPI ID' : 'HTTPS payment URL template'} hint={method.code === 'UPI' ? 'Example: restaurant@bank. Leave empty to hide this method’s QR.' : 'Include {amount}; optionally include {billNumber}. Leave empty to hide this method’s QR.'}>
          <input value={targets[method.code] || ''} disabled={busy} maxLength={180}
            placeholder={method.code === 'UPI' ? 'merchant@bank' : 'https://payments.example/pay?amount={amount}&bill={billNumber}'}
            onChange={event => setTargets(current => ({...current,[method.code]:event.target.value}))} />
        </Field>
      </section>)}</div>
      {error && <div className="notice error" role="alert"><p>{error.message}</p><ValidationIssues error={error} /><ApiErrorDetails error={error} /></div>}
      {saved && <p className="notice success" role="status">Payment QR settings saved.</p>}
      <div className="modal-actions"><Button type="button" className="subtle" disabled={busy} onClick={onClose}>Close</Button><Button busy={busy} disabled={loading}>Save payment QR settings</Button></div>
    </form>}
  </Modal>;
}
