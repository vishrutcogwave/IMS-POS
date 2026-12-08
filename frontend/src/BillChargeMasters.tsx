import { useState } from 'react';
import { FilePenLine, Plus, Trash2 } from 'lucide-react';
import { api } from './api';
import type { BillChargeMaster } from './types';
import { Badge, Button, Empty, Field, LoadError, Loading, Modal, PaginatedRows, useAction, useLoad, useMoney } from './ui';

export function BillChargeMasters({ outletId, outletName }: { outletId: string; outletName: string }) {
  const state = useLoad(() => api.billChargeMasters(outletId), [outletId]);
  const [editing, setEditing] = useState<BillChargeMaster | null | 'new'>(null);
  const [removing, setRemoving] = useState<BillChargeMaster | null>(null);
  const format = useMoney();
  const saved = async () => { await state.reload(); setEditing(null); };
  const remove = async () => { if (!removing) return; await api.deleteBillChargeMaster(outletId, removing.id); setRemoving(null); await state.reload(); };
  return <section className="card">
    <div className="section-heading"><div><h2>Extra charge options</h2><p>Create standard charges that staff can select on a bill. Amounts are saved with the bill when selected.</p></div>
      <Button onClick={() => setEditing('new')}><Plus size={16} />Add extra charge</Button></div>
    <p className="muted">{outletName} · Charges are available only in this outlet.</p>
    {state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading && !state.data ? <Loading /> : state.data?.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Charge</th><th>Amount</th><th>Status</th><th>Actions</th></tr></thead><tbody>
      <PaginatedRows rows={state.data} columns={4} renderRow={entry => <tr key={entry.id}><td><strong>{entry.name}</strong></td><td>{format(entry.amount)}</td><td><Badge status={entry.active ? 'AVAILABLE' : 'DISABLED'}>{entry.active ? 'Active' : 'Inactive'}</Badge></td><td><div className="heading-actions"><button className="text-button" onClick={() => setEditing(entry)}><FilePenLine size={15} />Edit</button><button className="text-button danger-text" onClick={() => setRemoving(entry)}><Trash2 size={15} />Delete</button></div></td></tr>} />
    </tbody></table></div> : <Empty title="No extra charge options" text="Add a charge here to make it selectable during billing and settlement." />}
    {editing !== null && <BillChargeDialog outletId={outletId} entry={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={saved} />}
    {removing && <RemoveChargeDialog entry={removing} onClose={() => setRemoving(null)} onConfirm={remove} />}
  </section>;
}

function BillChargeDialog({ outletId, entry, onClose, onSaved }: { outletId: string; entry?: BillChargeMaster; onClose: () => void; onSaved: () => Promise<void> }) {
  const [name, setName] = useState(entry?.name || ''); const [amount, setAmount] = useState(String(entry?.amount || ''));
  const [active, setActive] = useState(entry?.active ?? true); const action = useAction();
  return <Modal title={entry ? 'Edit extra charge' : 'Add extra charge'} subtitle="Staff can choose this preset when creating or settling a bill." onClose={onClose} noClose={action.busy}>
    <form onSubmit={event => { event.preventDefault(); void action.run(async () => { await api.saveBillChargeMaster(outletId, { name: name.trim(), amount: Number(amount), active }, entry?.id); await onSaved(); }); }}>
      <fieldset disabled={action.busy}><Field label="Charge name"><input required maxLength={120} value={name} onChange={event => setName(event.target.value)} placeholder="For example: Service charge" /></Field>
        <Field label="Amount"><input type="number" required min="0.01" step="0.01" value={amount} onChange={event => setAmount(event.target.value)} /></Field>
        <label className="check-field"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} />Available in billing</label></fieldset>
      {action.feedback}<div className="modal-actions"><Button type="button" className="subtle" onClick={onClose} disabled={action.busy}>Cancel</Button><Button busy={action.busy} disabled={!name.trim() || Number(amount) <= 0}>Save charge</Button></div>
    </form>
  </Modal>;
}

function RemoveChargeDialog({ entry, onClose, onConfirm }: { entry: BillChargeMaster; onClose: () => void; onConfirm: () => Promise<void> }) {
  const action = useAction();
  return <Modal title={`Delete “${entry.name}”?`} subtitle="If this charge has already been used, it will be deactivated so past bills remain intact." onClose={onClose} noClose={action.busy}>
    {action.feedback}<div className="modal-actions"><Button className="subtle" onClick={onClose}>Cancel</Button><Button className="danger" busy={action.busy} onClick={() => void action.run(onConfirm)}>Delete charge</Button></div>
  </Modal>;
}
