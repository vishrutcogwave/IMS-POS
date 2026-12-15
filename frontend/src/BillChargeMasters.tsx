import { useState } from 'react';
import { FilePenLine, Plus, Trash2 } from 'lucide-react';
import { api } from './api';
import type { BillChargeMaster } from './types';
import { Badge, Button, Empty, Field, LoadError, Loading, Modal, PaginatedRows, useAction, useLoad } from './ui';

export function BillChargeMasters({ outletId, outletName }: { outletId: string; outletName: string }) {
  const state = useLoad(() => api.billChargeMasters(outletId), [outletId]);
  const [editing, setEditing] = useState<BillChargeMaster | null | 'new'>(null);
  const [removing, setRemoving] = useState<BillChargeMaster | null>(null);
  const saved = async () => { await state.reload(); setEditing(null); };
  const remove = async () => { if (!removing) return; await api.deleteBillChargeMaster(outletId, removing.id); setRemoving(null); await state.reload(); };
  return <section className="card">
    <div className="section-heading"><div><h2>Service charges</h2><p>Set outlet-specific percentage charges. Active charges start selected on new bills; staff can remove any that do not apply.</p></div>
      <Button onClick={() => setEditing('new')}><Plus size={16} />Add service charge</Button></div>
    <p className="muted">{outletName} · The percentage is calculated on the discounted item subtotal before GST.</p>
    {state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading && !state.data ? <Loading /> : state.data?.length ? <div className="table-scroll"><table className="data-table compact-records"><thead><tr><th>Service charge</th><th>Rate</th><th>Status</th><th>Actions</th></tr></thead><tbody>
      <PaginatedRows rows={state.data} columns={4} renderRow={entry => <tr key={entry.id}><td data-label="Service charge"><strong>{entry.name}</strong>{entry.rate == null && <small>Legacy fixed charge — set a rate before enabling</small>}</td><td data-label="Rate">{entry.rate == null ? 'Not configured' : `${entry.rate}%`}</td><td data-label="Status"><Badge status={entry.active ? 'AVAILABLE' : 'DISABLED'}>{entry.active ? 'Active' : 'Inactive'}</Badge></td><td data-label="Actions"><div className="heading-actions"><button className="text-button" onClick={() => setEditing(entry)}><FilePenLine size={15} />Edit</button><button className="text-button danger-text" onClick={() => setRemoving(entry)}><Trash2 size={15} />Delete</button></div></td></tr>} />
    </tbody></table></div> : <Empty title="No service charges" text="Add percentage-based charges to make them available during billing." />}
    {editing !== null && <BillChargeDialog outletId={outletId} entry={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={saved} />}
    {removing && <RemoveChargeDialog entry={removing} onClose={() => setRemoving(null)} onConfirm={remove} />}
  </section>;
}

function BillChargeDialog({ outletId, entry, onClose, onSaved }: { outletId: string; entry?: BillChargeMaster; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(entry?.name || ''); const [rate, setRate] = useState(String(entry?.rate ?? ''));
  const [active, setActive] = useState(entry?.active ?? true); const action = useAction();
  return <Modal title={entry ? 'Edit service charge' : 'Add service charge'} subtitle="The selected rate is applied to the discounted item subtotal before GST." onClose={onClose} noClose={action.busy}>
    <form onSubmit={event => { event.preventDefault(); void action.run(async () => { await api.saveBillChargeMaster(outletId, { name: name.trim(), rate: Number(rate), active }, entry?.id); await onSaved(); }); }}>
      <fieldset disabled={action.busy}><Field label="Charge name"><input required maxLength={120} value={name} onChange={event => setName(event.target.value)} placeholder="For example: Service charge" /></Field>
        <Field label="Rate (%)"><input type="number" required min="0" max="100" step="0.01" value={rate} onChange={event => setRate(event.target.value)} /></Field>
        <label className="check-field"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} />Available in billing</label></fieldset>
      {action.feedback}<div className="modal-actions"><Button type="button" className="subtle" onClick={onClose} disabled={action.busy}>Cancel</Button><Button busy={action.busy} disabled={!name.trim() || rate === '' || !Number.isFinite(Number(rate)) || Number(rate) < 0 || Number(rate) > 100}>Save service charge</Button></div>
    </form>
  </Modal>;
}

function RemoveChargeDialog({ entry, onClose, onConfirm }: { entry: BillChargeMaster; onClose: () => void; onConfirm: () => Promise<void> }) {
  const action = useAction();
  return <Modal title={`Delete “${entry.name}”?`} subtitle="If this charge has already been used, it will be deactivated so past bills remain intact." onClose={onClose} noClose={action.busy}>
    {action.feedback}<div className="modal-actions"><Button className="subtle" onClick={onClose}>Cancel</Button><Button className="danger" busy={action.busy} onClick={() => void action.run(onConfirm)}>Delete charge</Button></div>
  </Modal>;
}
