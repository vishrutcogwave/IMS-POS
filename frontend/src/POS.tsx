import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, ArrowRightLeft, Check, ChefHat, ChevronDown, CirclePlus, FilePenLine, Minus, Plus, ReceiptText, Search, Send, ShoppingCart, Users, X } from 'lucide-react';
import './transfer.css';
import { api } from './api';
import { categoryGroupIds, itemCategoryIds } from './types';
import { MenuItemImage } from './MenuItemImage';
import { ScrollTabs, returnToMenu } from './ScrollTabs';
import { discountInputMaximum, discountLimitAmount, discountLimitText } from './discount';
import type { Catalog, Kot, MenuItem, Order, OrderItem } from './types';
import { activeLine, Badge, Button, CheckField, Empty, Field, itemName, label, LoadError, Loading, Modal, number, PageHeader, ReasonDialog, Refresh, useAction, useLoad, useMoney, useWorkspace } from './ui';

type OrderDialog = { type: 'item'; item: MenuItem } | { type: 'line'; line: OrderItem } | { type: 'remove-qr-line'; line: OrderItem } | { type: 'cancel-line'; kotId: string; items: OrderItem[]; quantity: number } | { type: 'void-kot'; kot: Kot } | { type: 'create' } | { type: 'details' | 'transfer-items' | 'transfer' | 'cancel' | 'bills' } | null;
function groupCartItems(items: OrderItem[]) {
  const groups = new Map<string, { items: OrderItem[]; quantity: number; total: number }>();
  for (const item of items) {
    const modifiers = (item.modifiers ?? []).map(modifier =>
      typeof modifier === 'string' ? [modifier] : [modifier.name, number(modifier.price)]);
    const key = JSON.stringify([
      item.menu_item_id, item.category_id, item.menu_group_id, itemName(item), item.variant ?? '', item.notes ?? '', number(item.unit_price),
      number(item.tax_rate), !!item.non_chargeable, modifiers.map(value => JSON.stringify(value)).sort(),
    ]);
    const row = groups.get(key) ?? { items: [], quantity: 0, total: 0 };
    row.items.push(item);
    row.quantity += number(item.quantity);
    row.total += number(item.total ?? item.line_total ?? number(item.unit_price) * number(item.quantity));
    groups.set(key, row);
  }
  return [...groups.entries()];
}
export function POSPage({ initialOrderId, initialTableId }: { initialOrderId?: string; initialTableId?: string }) {
  const { outletId, outlet, can, navigate } = useWorkspace(); const format = useMoney();
  const cart = useRef<HTMLElement>(null);
  const menuAnchor = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const cartToggle = useRef<HTMLButtonElement>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [voidQuantity, setVoidQuantity] = useState(1);
  const [selected, setSelected] = useState(initialOrderId || '');
  const [dialog, setDialog] = useState<OrderDialog>(initialTableId ? { type: 'create' } : null);
  const [group, setGroup] = useState('all');
  const [ncKot, setNcKot] = useState(false);
  const [openCategory, setOpenCategory] = useState(false);
  const [openGroup, setOpenGroup] = useState('');
  const [openRoute, setOpenRoute] = useState('');
  const [openName, setOpenName] = useState('');
  const [openRate, setOpenRate] = useState('');
  const [openTax, setOpenTax] = useState('');
  const [openQty, setOpenQty] = useState(1);
  const [openNotes, setOpenNotes] = useState('');
  const [ncDepartmentId, setNcDepartmentId] = useState('');
  const [ncReason, setNcReason] = useState('');
  const [category, setCategory] = useState('all'); const [search, setSearch] = useState('');
  const resources = useLoad(async () => ({ catalog: await api.catalog(outletId), orders: await api.orders(outletId) }), [outletId]);
  const detail = useLoad(() => selected ? api.order(selected) : Promise.resolve(null), [selected]);
  const order = detail.data?.id === selected ? detail.data : null; const catalog = resources.data?.catalog;
  const action = useAction(() => { detail.reload(); resources.reload(); });
  const update = (value: Order) => { detail.setData(value); setSelected(value.id); resources.reload(); };
  const close = () => setDialog(null);
  function afterItemRemoval(value: Order) {
    if (value.status === 'CANCELLED' && value.table_id) navigate({ page: 'floor' });
    else update(value);
  }
  useEffect(() => {
    const bar = controls.current;
    if (!bar) return;
    const measure = () => {
      bar.parentElement?.style.setProperty('--menu-offset', bar.offsetHeight + 'px');
      if (window.innerWidth > 1080) setCartOpen(false);
    };
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(bar);
    return () => observer.disconnect();
  }, [!!catalog]);
  useEffect(() => { if (initialOrderId) setSelected(initialOrderId); }, [initialOrderId]);
  useEffect(() => { const timer = setInterval(resources.reload, 30000); return () => clearInterval(timer); }, [resources.reload]);
  useEffect(() => {
    if (catalog && category !== 'all' && !catalog.categories.some(row => row.id === category && row.available && (group === 'all' || categoryGroupIds(row).includes(group)))) setCategory('all');
  }, [catalog, category, group]);
  useEffect(() => { if (cartOpen) cart.current?.focus({ preventScroll: true }); }, [cartOpen]);
  useEffect(() => { if (!cartOpen) return; const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setCartOpen(false); cartToggle.current?.focus(); } }; window.addEventListener('keydown', closeOnEscape); return () => window.removeEventListener('keydown', closeOnEscape); }, [cartOpen]);
  const lines = order?.items?.filter(activeLine) || []; const unsent = lines.filter(l => number(l.sent_quantity) < number(l.quantity));
  const cartQuantity = lines.reduce((sum, line) => sum + number(line.quantity), 0);
  const editable = !!order && ['DRAFT', 'OPEN'].includes(order.status);
  const billed = order && ['SETTLED', 'BILL_PENDING'].includes(order.status)
    ? (order.bills ?? []).filter(b => b.status === 'PAID' || b.status === 'OPEN') : [];
  const cartTotal = billed.length
    ? billed.reduce((sum, b) => sum + Math.round(number(b.total) * 100), 0) / 100
    : order?.total ?? 0;
  const ncDepartments = (catalog?.ncDepartments ?? []).filter(department => department.active);
  const ncReady = !ncKot || ncDepartments.some(department => department.id === ncDepartmentId) && !!ncReason.trim();
  async function sendKot(current: Order) {
    update(await api.send(current.id, current.version, ncKot ? { ncDepartmentId, ncReason: ncReason.trim() } : undefined));
    setNcKot(false);
    setNcDepartmentId('');
    setNcReason('');
  }
  function changeQuantity(current: Order, line: OrderItem, delta: number) {
    const quantity = number(line.quantity) + delta;
    void action.run(async () => {
      if (delta < 0 && line.qr_request_line_id) { setVoidQuantity(-delta); setDialog({ type: 'remove-qr-line', line }); }
      else if (quantity === 0) afterItemRemoval(await api.cancelItem(current.id, line.id, current.version));
      else update(await api.editItem(current.id, line.id, { version: current.version, quantity }));
    });
  }
  const groups = (catalog?.groups || []).filter(group => catalog?.categories.some(category => categoryGroupIds(category).includes(group.id) && category.available));
  const activeGroup = group === 'all' ? 'all' : groups.some(row => row.id === group) ? group : groups[0]?.id || 'all';
  const categories = (catalog?.categories || []).filter(row => row.available && (activeGroup === 'all' || categoryGroupIds(row).includes(activeGroup)));
  const categoryIds = new Set(categories.map(row => row.id));
  const itemsIn = (ids: Set<string>) => (catalog?.items || []).filter(item => item.available && itemCategoryIds(item).some(id => ids.has(id))).map(item => {
    const categoryId = ids.has(item.category_id) ? item.category_id : itemCategoryIds(item).find(id => ids.has(id))!;
    const category = categories.find(row => row.id === categoryId);
    return { ...item, category_id: categoryId, order_group_id: activeGroup === 'all' ? category?.group_id : activeGroup };
  });
  const groupItems = itemsIn(categoryIds);
  const menu = itemsIn(category === 'all' ? categoryIds : new Set([category])).filter(item => `${item.name} ${item.description || ''}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="pos-page">{can('OPEN_BILL') && order && editable && <div className="open-category-tools">
  {groups.map(g => <button type="button" className="button secondary" key={g.id} onClick={() => { setOpenGroup(g.id); setOpenRoute(catalog?.categories.find(c => c.available && categoryGroupIds(c).includes(g.id))?.id || ''); setOpenName(''); setOpenRate(''); setOpenTax(''); setOpenQty(1); setOpenNotes(''); setOpenCategory(true); }}>+ Open {g.name}</button>)}
  </div>}
  {openCategory && order && catalog && <Modal title={'Open ' + (groups.find(g => g.id === openGroup)?.name || 'category')} onClose={() => setOpenCategory(false)}>
    <form className="manual-form" onSubmit={e => { e.preventDefault(); void action.run(async () => {
      update(await api.addOpenCategory(order.id, { version: order.version, groupId: openGroup, categoryId: openRoute, name: openName.trim(), rate: Number(openRate), taxId: openTax || null, quantity: openQty, notes: openNotes }));
      setOpenCategory(false);
    }); }}>
      <label className="field">Item name<input required maxLength={160} value={openName} onChange={e => setOpenName(e.target.value)} /></label>
      <label className="field">Rate<input required type="number" min="0.01" max="9999999" step="0.01" value={openRate} onChange={e => setOpenRate(e.target.value)} /></label>
      <label className="field">Tax<select value={openTax} onChange={e => setOpenTax(e.target.value)}><option value="">No tax</option>{catalog.taxes.map(t => <option key={t.id} value={t.id}>{t.name} · {t.rate}%</option>)}</select></label>
      <label className="field">Category for KOT routing<select required value={openRoute} onChange={e => setOpenRoute(e.target.value)}>{catalog.categories.filter(c => c.available && categoryGroupIds(c).includes(openGroup)).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label className="field">Quantity<input required type="number" min="1" max="999" value={openQty} onChange={e => setOpenQty(Number(e.target.value))} /></label>
      <label className="field">Special instructions<textarea maxLength={2000} value={openNotes} onChange={e => setOpenNotes(e.target.value)} /></label>
      <p>Total including tax {format(Number(openRate || 0) * openQty * (1 + Number(catalog.taxes.find(t => t.id === openTax)?.rate || 0) / 100))}</p>
      {action.feedback}<Button disabled={action.blocked || !openRoute}>Add to order</Button>
    </form>
  </Modal>}
  <PageHeader eyebrow="LET’S MAKE IT A GREAT SERVICE" title={order?.table_name ? (order.table_section ? order.table_section + ' · ' : '') + 'Table ' + order.table_name : 'Table order'} actions={<><Refresh onClick={() => { resources.reload(); detail.reload(); }} busy={resources.loading || detail.loading} /><Button className="secondary" onClick={() => navigate({ page: 'floor' })}>Back to tables</Button></>} />{resources.error && <LoadError error={resources.error} retry={resources.reload} />}{resources.loading && !catalog ? <Loading text="Bringing your menu to the table…" /> : catalog && <><div ref={menuAnchor} className="menu-controls-anchor" /><div ref={controls} className="pos-menu-controls"><ScrollTabs className="tabs pos-group-tabs" label="Menu groups">
      <button type="button" className={activeGroup === 'all' ? 'active' : ''} aria-pressed={activeGroup === 'all'} onClick={() => { setGroup('all'); setCategory('all'); returnToMenu(menuAnchor.current); }}>All</button>
      {groups.map(row => <button type="button" key={row.id} className={row.id === activeGroup ? 'active' : ''}
        aria-pressed={row.id === activeGroup} onClick={() => { setGroup(row.id); setCategory('all'); returnToMenu(menuAnchor.current); }}>{row.name}</button>)}
    </ScrollTabs><label className="pos-category-picker"><span>Category</span><select aria-label="Menu category" value={category} onChange={event => { setCategory(event.target.value); returnToMenu(menuAnchor.current); }}><option value="all">All categories · {groupItems.length} items</option>{[...categories].sort((a, b) => a.sort_order - b.sort_order).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label></div><div className="pos-workspace"><aside className="category-rail" aria-label="Menu categories"><div className="category-rail-title">THE MENU<span>{groupItems.length}</span></div><button className={category === 'all' ? 'active' : ''} onClick={() => { setCategory('all'); returnToMenu(menuAnchor.current); }}><span className="category-symbol tone-0">ALL</span><span>All categories<small>{groupItems.length} items</small></span></button>{[...categories].sort((a, b) => a.sort_order - b.sort_order).map((c, i) => <button key={c.id} className={category === c.id ? 'active' : ''} onClick={() => { setCategory(c.id); returnToMenu(menuAnchor.current); }}>{c.image_id ? <img className="category-symbol-image" src={api.menuImageUrl('CATEGORY',c.id,c.outlet_id)} alt="" loading="lazy" /> : <span className={`category-symbol tone-${i % 4}`}>{c.name.slice(0, 2).toUpperCase()}</span>}<span>{c.name}<small>{catalog.items.filter(m => m.available && itemCategoryIds(m).includes(c.id)).length} items</small></span></button>)}<div className="category-bottom"><ChefHat size={22} /><p>Good food.<br /><strong>Even better service.</strong></p></div></aside><section className="menu-pane"><div className="menu-toolbar"><div className="search-box"><Search size={18} /><input value={search} onChange={e => { setSearch(e.target.value); returnToMenu(menuAnchor.current); }} placeholder="Search the menu…" aria-label="Search menu items" />{search && <button className="icon-button" onClick={() => setSearch('')} aria-label="Clear search"><X size={15} /></button>}</div></div><div className="menu-section-heading"><h2>{category === 'all' ? (activeGroup === 'all' ? 'All items' : 'All items · ' + (groups.find(row => row.id === activeGroup)?.name || 'Group')) : catalog.categories.find(c => c.id === category)?.name}</h2><span>{menu.length} items</span></div>{!order && <div className="menu-callout"><CirclePlus size={18} /><span>Start or resume an order to add dishes.</span><button className="text-button" onClick={() => navigate({ page: 'floor' })}>Start order <ArrowRight size={14} /></button></div>}{menu.length ? <div className="menu-grid">{menu.map(item => <button key={item.id} className={`menu-item ${!item.available ? 'unavailable' : ''}`} disabled={!item.available || action.blocked || (!!order && !editable) || detail.loading} onClick={() => { if (!order) navigate({ page: 'floor' }); else if (item.variants?.length || item.modifiers?.length) setDialog({ type: 'item', item }); else void action.run(async () => {
  update(await api.addItem(order.id, { version: order.version, menuItemId: item.id, categoryId: item.category_id, groupId: item.order_group_id, quantity: 1, variant: '', modifiers: [], notes: '' }));
}); }}><div className="menu-item-meta"><span>{!item.available ? 'UNAVAILABLE' : item.variants?.length ? 'CUSTOMISABLE' : catalog.categories.find(c => c.id === item.category_id)?.department || 'FRESHLY MADE'}</span></div><MenuItemImage className="pos-menu-item-image" src={item.image_id ? api.menuImageUrl('ITEM',item.id,item.outlet_id) : null} /><h3>{item.name}</h3><p>{item.description || catalog.categories.find(c => c.id === item.category_id)?.name}</p><div className="menu-item-footer"><strong>{format(item.price)}</strong><span className="add-dish"><Plus size={18} /></span></div></button>)}</div> : <Empty title="No dishes found" text={catalog.items.length ? 'Try a different search or category.' : 'Add your restaurant menu in Settings to get started.'} />}</section>{cartOpen && <button type="button" className="mobile-cart-scrim" aria-label="Close cart" onClick={() => { setCartOpen(false); cartToggle.current?.focus(); }} />}<aside className={`cart-pane${cartOpen ? ' mobile-cart-open' : ''}`} ref={cart} tabIndex={-1} aria-label="Current order" role={cartOpen ? 'dialog' : undefined} aria-modal={cartOpen ? 'true' : undefined}><div className="cart-header"><div><span className="eyebrow">CURRENT ORDER</span><h2>{order ? `#${order.order_number}` : 'Ready when you are'}</h2></div>{order && <Badge status={order.status} />}<button type="button" className="icon-button mobile-cart-close" aria-label="Close cart" onClick={() => { setCartOpen(false); cartToggle.current?.focus(); }}><X size={18} /></button></div><div className="order-selector"><select aria-label="Resume an open order" value={selected} disabled={action.blocked} onChange={e => { setSelected(e.target.value); setCartOpen(false); action.clear(); }}><option value="">Resume an active order…</option>{resources.data?.orders.map(o => <option key={o.id} value={o.id}>#{o.order_number} · {o.table_name ? `${o.table_section ? `${o.table_section} · ` : ''}${o.table_name}` : label(o.service_mode)}{o.customer_name || o.customer_phone ? ` · ${o.customer_name || o.customer_phone}` : ''} · {format(o.total)}</option>)}{order && !resources.data?.orders.some(o => o.id === order.id) && <option value={order.id}>#{order.order_number}</option>}</select><ChevronDown size={16} /></div>{detail.error ? <LoadError error={detail.error} retry={detail.reload} /> : detail.loading && selected ? <Loading text="Loading order…" /> : order ? <><div className="order-context"><span>{order.table_name || catalog.tables.find(t => t.id === order.table_id)?.name || label(order.service_mode)}{order.table_section ? ` · ${order.table_section}` : ''}</span><span><Users size={14} />{order.covers} pax</span>{order.waiter_name && <span>Steward: {order.waiter_name}</span>}<button className="icon-button" title="Edit order details" aria-label="Edit order details" disabled={!editable || action.blocked} onClick={() => setDialog({ type: 'details' })}><FilePenLine size={17} /></button></div>{(order.customer_name || order.customer_phone) && <div className="cart-customer">Guest: {order.customer_name || order.customer_phone}{order.customer_name && order.customer_phone ? ` · ${order.customer_phone}` : ''}</div>}{order.notes && <div className="order-note">{order.notes}</div>}<div className="cart-lines">{unsent.length ? <>{unsent.length > 0 && <div className="line-section"><span className="tiny-dot orange-dot" />KOT NOT SENT<span>{unsent.length}</span></div>}{groupCartItems(unsent).map(([key, group]) => {
        const line = group.items[0];
        const increment = group.items.find(item => number(item.quantity) < 999);
        const decrement = group.items[group.items.length - 1];
        const name = itemName(line);
      return <div key={key} className="cart-line">
          <div className="cart-line-title"><strong>{name}</strong><span>{format(group.total)}</span></div>
          {line.menu_group_name && <small>{line.menu_group_name}</small>}
          {line.variant && <small>{line.variant}</small>}
          {!!line.modifiers?.length && <small>+ {line.modifiers.map(m => typeof m === 'string' ? m : m.name).join(', ')}</small>}
          {line.notes && <p className="line-note"><strong>Kitchen:</strong> “{line.notes}”</p>}
          <div className="cart-line-bottom">
            <span className="quantity-label">{format(line.unit_price)} each</span>
            <div className="line-controls" aria-label={name + ' quantity'}>
              <button type="button" aria-label={'Decrease ' + name} disabled={!editable || action.blocked}
                onClick={() => changeQuantity(order, decrement, -1)}><Minus size={15} /></button>
              <strong className="cart-quantity">{group.quantity}</strong>
              <button type="button" aria-label={'Increase ' + name} disabled={!editable || action.blocked || !increment}
                onClick={() => { if (increment) changeQuantity(order, increment, 1); }}><Plus size={15} /></button>
            </div>
          </div>
          {editable && group.items.length === 1 && <button type="button" className="text-button" disabled={action.blocked}
            onClick={() => setDialog({ type: 'line', line })}>{line.notes ? 'Edit kitchen instructions' : 'Add kitchen instructions'}</button>}
        </div>;
      })}</> : <Empty title="No new items" text="Add dishes from the menu. Sent items appear under their KOT below." />}</div><div className="cart-footer">{action.feedback}{billed.length ? <div className="totals">{billed.map(b => <div key={b.id}><span>{b.bill_number} · {label(b.status)}</span><strong>{format(b.total)}</strong></div>)}<div className="grand-total"><span>Bill total</span><strong>{format(cartTotal)}</strong></div></div> : <div className="totals"><div><span>Subtotal</span><strong>{format(order.subtotal)}</strong></div><div><span>Discount {can('DISCOUNT') && editable && <button className="text-button" onClick={() => setDialog({ type: 'details' })} disabled={action.blocked}>Edit</button>}</span><strong>− {format(order.discount)}</strong></div><div><span>Taxes</span><strong>{format(order.tax)}</strong></div><div className="grand-total"><span>Total</span><strong>{format(order.total)}</strong></div></div>}<p className="server-note">{billed.length ? "Includes bill adjustments and rounding" : "Calculated by your restaurant server"}</p>{editable && <>{unsent.length > 0 && <fieldset disabled={action.busy} className="kot-send-options">
  <legend>KOT type</legend>
  <label><input type="radio" name="kot-type" checked={!ncKot} onChange={() => setNcKot(false)} /> Normal KOT</label>
  <label><input type="radio" name="kot-type" checked={ncKot} onChange={() => setNcKot(true)} /> NC KOT</label>
  {ncKot && <>
    <p className="small-text muted">All unsent items in this batch will be non-chargeable.</p>
    <Field label="NC department"><select value={ncDepartmentId} onChange={event => setNcDepartmentId(event.target.value)}>
      <option value="">Select a department</option>
      {ncDepartments.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}
    </select></Field>
    {!ncDepartments.length && <p className="notice info">Add an active department in Masters → NC Departments.</p>}
    <Field label="NC reason"><textarea value={ncReason} maxLength={500} onChange={event => setNcReason(event.target.value)} /></Field>
  </>}
</fieldset>}<Button className="full" disabled={!unsent.length || !ncReady || action.blocked} busy={action.busy} onClick={() => void action.run(() => sendKot(order), ncKot ? 'NC KOT queued.' : 'KOT queued.')}><Send size={17} />{ncKot ? 'Send NC KOT' : 'Send KOT'}{unsent.length > 0 && <span className="button-count">{unsent.length}</span>}</Button>{can('BILL') && <Button className="secondary full" disabled={!lines.length || unsent.length > 0 || action.blocked} onClick={() => { setCartOpen(false); setDialog({ type: 'bills' }); }}><ReceiptText size={17} />Create bill / split bill</Button>}{!!unsent.length && can('BILL') && <p className="small-text muted center">Send all items before creating a bill.</p>}</>}{order.status === 'BILL_PENDING' && can('BILL') && <Button className="full" onClick={() => navigate({ page: 'bills', billId: order.bills?.find(b => b.status !== 'CANCELLED' && b.status !== 'PAID')?.id })}><ReceiptText size={17} />View & settle bills</Button>}{!!order.kots?.length && <details className="order-kots" open>
  <summary>KOTs ({order.kots.length})</summary>
  {order.kots.map(kot => <section key={kot.id}>
    <div className="order-kot-row">
      <div><strong>{kot.kot_number}</strong>{kot.nc_department_name && <small>NC · {kot.nc_department_name}</small>}
        {kot.nc_reason && <small>{kot.nc_reason}</small>}{kot.status === 'CANCELLED' && kot.reason && <small>Void reason: {kot.reason}</small>}</div>
      {kot.status === 'CANCELLED' ? <Badge status="CANCELLED">Voided</Badge> :
        !kot.shared_ticket && editable && can('CANCEL') && <button type="button" className="text-button danger-text" disabled={action.blocked}
          onClick={() => setDialog({ type: 'void-kot', kot })}>Void KOT</button>}
    </div>
    {kot.status !== 'CANCELLED' && groupCartItems(kot.items.flatMap(item => {
      const line = lines.find(entry => entry.id === item.order_item_id);
      return line?.sent_quantity ? [line] : [];
    })).map(([key, group]) => {
      const line = group.items[0];
      return <div className="order-kot-row sent-line" key={key}>
        <div><strong>{itemName(line)}</strong>
          {line.variant && <small>{line.variant}</small>}
          {!!line.modifiers?.length && <small>{line.modifiers.map(modifier => typeof modifier === 'string' ? modifier : modifier.name).join(', ')}</small>}
          {line.notes && <small>{line.notes}</small>}
          <small>{group.quantity} sent</small>
        </div>
        {editable && can('CANCEL') && <button type="button" className="text-button danger-text" disabled={action.blocked}
          aria-label={'Void ' + itemName(line)} onClick={() => {
            setVoidQuantity(1);
            setDialog({ type: 'cancel-line', kotId: kot.id, items: group.items, quantity: group.quantity });
          }}>Void item</button>}
      </div>;
    })}
  </section>)}</details>}<div className="cart-secondary-actions">{can('TRANSFER') && editable && <button className="text-button" onClick={() => setDialog({ type: 'transfer' })} disabled={action.blocked}><ArrowRightLeft size={14} />Transfer table</button>}{can('TRANSFER_ITEMS') && editable && order.status==='OPEN' && order.service_mode==='DINE_IN' && lines.length>0 && <button className="text-button" onClick={()=>setDialog({type:'transfer-items'})} disabled={action.blocked}><ArrowRightLeft size={14}/>Transfer items</button>}{can('CANCEL') && ['DRAFT', 'OPEN', 'BILL_PENDING'].includes(order.status) && <button className="text-button danger-text" onClick={() => setDialog({ type: 'cancel' })} disabled={action.blocked}>{order.status === 'DRAFT' ? 'Discard draft' : 'Cancel order'}</button>}</div></div></> : <div className="cart-empty"><div className="receipt-illustration"><ReceiptText size={49} strokeWidth={1.1} /></div><h3>A table full of possibilities.</h3><p>Start a new order, or resume an active service above.</p><Button onClick={() => navigate({ page: 'floor' })}><Plus size={17} />Start an order</Button><div className="cart-empty-foot"><Check size={15} />Saved as you serve</div></div>}</aside>{order && !cartOpen && <button ref={cartToggle} type="button" className="mobile-cart-toggle" onClick={() => setCartOpen(true)} aria-label={`Open cart, ${cartQuantity} ${cartQuantity === 1 ? 'item' : 'items'}, ${format(cartTotal)}`}><ShoppingCart size={21} /><span>Cart</span><b>{cartQuantity}</b><strong>{format(cartTotal)}</strong></button>}</div></>}
    {dialog?.type === 'create' && catalog && initialTableId && <CreateOrderDialog catalog={catalog} tableId={initialTableId} onClose={() => navigate({ page: 'floor' })} onCreated={value => { update(value); close(); }} />}
    {dialog?.type === 'item' && order && <ItemDialog item={dialog.item} order={order} onClose={close} onSaved={update} onConflict={() => { detail.reload(); close(); }} />}
    {dialog?.type === 'line' && order && <LineDialog line={dialog.line} order={order} onClose={close} onSaved={update} onConflict={() => { detail.reload(); close(); }} />}
    {dialog?.type === 'remove-qr-line' && order && <ReasonDialog title={'Decline ' + itemName(dialog.line) + '?'}
      text="This removes the selected quantity from the POS order and shows the guest that it was declined, with your reason."
      danger onClose={() => { close(); detail.reload(); }}
      onConfirm={async reason => afterItemRemoval(await api.cancelItem(order.id, dialog.line.id, order.version, reason, voidQuantity))}>
      <Field label="Quantity to decline"><input type="number" min={1} max={number(dialog.line.quantity)} step={1} value={voidQuantity || ''} onChange={event => setVoidQuantity(Number(event.target.value))} required /></Field>
    </ReasonDialog>}
    {dialog?.type === 'cancel-line' && order && <ReasonDialog title={'Void ' + itemName(dialog.items[0])}
      text="Select the quantity to remove. A VOID KOT slip will print for that quantity." danger
      onClose={() => { close(); detail.reload(); }}
      onConfirm={async reason => afterItemRemoval(await api.voidKotItems(dialog.kotId, { version: order.version, orderId: order.id, orderItemIds: dialog.items.map(item => item.id), quantity: voidQuantity, reason }))}>
      <Field label="Quantity to void"><input type="number" min={1} max={dialog.quantity} step={1}
        value={voidQuantity || ''} onChange={event => setVoidQuantity(Number(event.target.value))} required /></Field>
    </ReasonDialog>}
     {dialog?.type === 'details' && order && <DetailsDialog order={order} onClose={close} onSaved={update} onConflict={() => { detail.reload(); close(); }} />}
    {dialog?.type === 'transfer-items' && order && catalog && <TransferItemsDialog order={order} catalog={catalog} onClose={close} onSaved={update} />}
    {dialog?.type === 'transfer' && order && catalog && <TransferDialog order={order} catalog={catalog} onClose={() => { close(); detail.reload(); resources.reload(); }} onSaved={update} />}
    {dialog?.type === 'void-kot' && order && <ReasonDialog title={`Void ${dialog.kot.kot_number ?? 'KOT'}?`}
      text="This removes the remaining items on the ticket and queues a VOID KOT slip at its original printer."
      danger onClose={close} onConfirm={async reason => {
        await api.cancelKot(dialog.kot.id, reason);
        afterItemRemoval(await api.order(order.id));
      }} />}
    {dialog?.type === 'cancel' && order && <ReasonDialog title="Cancel this order?" text="Unpaid bills will be voided and kitchen cancellation jobs queued. Orders with paid bills cannot be cancelled." danger onClose={() => { close(); detail.reload(); }} onConfirm={async reason => update(await api.cancelOrder(order.id, order.version, reason))} />}
    {dialog?.type === 'bills' && order && <SplitDialog order={order} catalog={catalog} onClose={close} onSaved={value => { update(value); navigate({ page: 'floor' }); }} onConflict={() => { detail.reload(); close(); }} />}
    {!outlet?.service_modes?.length && catalog && <div className="notice info">Configure this outlet's service modes in Settings before opening an order.</div>}
  </div>;
}
function CreateOrderDialog({ catalog, tableId, onClose, onCreated }: {
  catalog: Catalog; tableId: string; onClose: () => void; onCreated: (order: Order) => void;
}) {
  const { outletId } = useWorkspace();
  const [pax, setPax] = useState('1');
  const [stewardId, setStewardId] = useState('');
  const stewards = (catalog.stewards ?? []).filter(steward => steward.active);
  const action = useAction(onClose);
  const table = catalog.tables.find(row => row.id === tableId);
  return <Modal title={table ? `Open table ${table.name}` : 'Open table'} subtitle={`${catalog.outlet.name}${table?.section ? ` · ${table.section}` : ''}`} onClose={onClose} noClose={action.busy}>
    <form onSubmit={event => {
      event.preventDefault();
      void action.run(async () => {
        const order = await api.createOrder({ outletId, tableId, serviceMode: 'DINE_IN', covers: Number(pax),
          stewardId, notes: '', customerName: '' });
        onCreated(order);
      });
    }}>
      <fieldset disabled={action.blocked}>
        <Field label="Pax"><input type="number" min={1} max={100} step={1} required value={pax} onChange={event => setPax(event.target.value)} /></Field>
        <Field label="Steward"><select required value={stewardId} onChange={event => setStewardId(event.target.value)}>
          <option value="">Select a steward</option>
          {stewards.map(steward => <option key={steward.id} value={steward.id}>{steward.name}</option>)}
        </select></Field>
        {!stewards.length && <p className="notice info">Add an active steward in Masters → Stewards for this branch. The list is shared by its outlets.</p>}
      </fieldset>
      {action.feedback}
      <div className="modal-actions"><Button type="button" className="secondary" onClick={onClose}>Cancel</Button>
        <Button type="submit" busy={action.busy} disabled={!table || !stewardId}>Open table</Button>
      </div>
    </form>
  </Modal>;
}

interface EditProps { order: Order; onClose: () => void; onSaved: (order: Order) => void; onConflict: () => void }
function ItemDialog({ item, order, onClose, onSaved, onConflict }: EditProps & { item: MenuItem }) {
  const format = useMoney(); const action = useAction(onConflict); const [variant, setVariant] = useState(item.variants?.[0]?.name || ''); const [modifiers, setModifiers] = useState<string[]>([]); const [quantity, setQuantity] = useState(1);
  return <Modal title={item.name} subtitle={item.description || 'Make it just right for your guest.'} onClose={onClose} noClose={action.busy}><form onSubmit={e => { e.preventDefault(); void action.run(async () => { onSaved(await api.addItem(order.id, { version: order.version, menuItemId: item.id, categoryId: item.category_id, groupId: item.order_group_id, quantity, variant, modifiers, notes: '' })); onClose(); }); }}><fieldset disabled={action.blocked}>{!!item.variants?.length && <Field label="Choose a size / variant"><div className="variant-options" role="group" aria-label="Choose a size or variant">{item.variants.map(v => <button type="button" key={v.name} className={`variant-option ${variant === v.name ? 'selected' : ''}`} aria-pressed={variant === v.name} onClick={() => setVariant(v.name)}><strong>{v.name}</strong><span>{format(v.price)}</span></button>)}</div></Field>}{!!item.modifiers?.length && <div className="modifier-list"><h3>A little extra</h3>{item.modifiers.map(m => <CheckField key={m.name} label={`${m.name} · +${format(m.price)}`} checked={modifiers.includes(m.name)} onChange={checked => setModifiers(v => checked ? [...v, m.name] : v.filter(n => n !== m.name))} />)}</div>}<Field label="Quantity"><div className="quantity-picker"><button type="button" aria-label="Decrease quantity" disabled={quantity <= 1} onClick={() => setQuantity(q => q - 1)}><Minus size={18} /></button><input type="number" required min={1} max={999} step={1} value={quantity} onChange={e => setQuantity(Number(e.target.value))} /><button type="button" aria-label="Increase quantity" disabled={quantity >= 999} onClick={() => setQuantity(q => q + 1)}><Plus size={18} /></button></div></Field></fieldset>{action.feedback}<div className="modal-actions"><span className="small-text muted">Menu prices are verified by the server.</span><Button busy={action.busy} disabled={action.blocked}>Save to order <Plus size={17} /></Button></div></form></Modal>;
}
function LineDialog({ line, order, onClose, onSaved, onConflict }: EditProps & { line: OrderItem }) {
  const [quantity, setQuantity] = useState(line.quantity); const [notes, setNotes] = useState(line.notes || ''); const action = useAction(onConflict);
  return <Modal title={`Edit ${itemName(line)}`} subtitle="Only unsent lines can be edited. Instructions print on the kitchen ticket only." onClose={onClose} noClose={action.busy}><form onSubmit={e => { e.preventDefault(); void action.run(async () => { onSaved(await api.editItem(order.id, line.id, { version: order.version, quantity: line.qr_request_line_id ? line.quantity : quantity, notes })); onClose(); }); }}><fieldset disabled={action.blocked}>{line.qr_request_line_id ? <Field label="Quantity"><input type="number" value={line.quantity} readOnly /><small>Use the minus control on the order to decline a QR-requested quantity with a reason.</small></Field> : <Field label="Quantity"><input type="number" required min={1} step={1} max={999} value={quantity} onChange={e => setQuantity(Number(e.target.value))} /></Field>}<Field label="Kitchen instructions"><textarea maxLength={2000} value={notes} placeholder="For example: extra spicy, serve cold, no onions" onChange={e => setNotes(e.target.value)} /></Field></fieldset>{action.feedback}<div className="modal-actions"><Button busy={action.busy} disabled={action.blocked}>Save changes</Button></div></form></Modal>;
}
function DetailsDialog({ order, onClose, onSaved, onConflict }: EditProps) {
  const { can, session } = useWorkspace(); const [name, setName] = useState(order.customer_name || ''); const [notes, setNotes] = useState(order.notes || ''); const [discount, setDiscount] = useState(number(order.discount)); const action = useAction(onConflict);
  return <Modal title="Order details" subtitle={`Order #${order.order_number} · Changes are checked against the current order version.`} onClose={onClose} noClose={action.busy}><form onSubmit={e => { e.preventDefault(); void action.run(async () => { onSaved(await api.editOrder(order.id, { version: order.version, notes, customerName: name, ...(can('DISCOUNT') && discount !== number(order.discount) ? { discount } : {}) })); onClose(); }); }}><fieldset disabled={action.blocked}><Field label="Guest name"><input value={name} onChange={e => setName(e.target.value)} /></Field><Field label="Order notes"><textarea value={notes} onChange={e => setNotes(e.target.value)} /></Field>{can('DISCOUNT') && <Field label="Discount amount" hint={`Fixed amount. This login’s limit is ${discountLimitText(session.user)}.`}><input type="number" min={0} max={Math.max(discountInputMaximum(session.user, number(order.subtotal), 'AMOUNT', number(order.discount)), number(order.discount))} step="0.01" required value={discount} onChange={e => setDiscount(Number(e.target.value))} /></Field>}</fieldset>{action.feedback}<div className="modal-actions"><Button busy={action.busy} disabled={action.blocked}>Save order details</Button></div></form></Modal>;
}
function TransferItemsDialog({ order, catalog, onClose, onSaved }: Omit<EditProps, 'onConflict'> & { catalog: Catalog }) {
  const { can } = useWorkspace();
  const [table, setTable] = useState('');
  const [search, setSearch] = useState('');
  const [slip, setSlip] = useState(false);
  const [counts, setCounts] = useState<Record<string,number>>({});
  const active = useLoad(() => api.orders(order.outlet_id), [order.outlet_id]);
  const targets = catalog.tables.flatMap(t => {
    const occupants = active.data?.filter(o => o.table_id === t.id) || [];
    if (!active.data || order.table_id === t.id || occupants.length > 1 || (occupants.length && occupants[0].status !== 'OPEN')) return [];
    return [{ ...t, occupant: occupants[0] }];
  });
  const dest = targets.find(t => t.id === table);
  const lines = order.items.filter(activeLine);
  const selected = lines.filter(i => counts[i.id] > 0);
  const total = selected.reduce((sum,i) => sum + counts[i.id],0);
  const sent = selected.some(i => i.sent_quantity > 0);
  const visible = lines.filter(i => [itemName(i),i.variant,i.notes].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  return <ReasonDialog title={'Transfer items from ' + order.table_name} text="Sent items keep their KOT. Unsent items still need to be sent from the destination." onClose={onClose}
    onConfirm={async reason => {
      if (!dest || !total) throw new Error('Select items and a destination table.');
      onSaved(await api.transferItems(order.id,{version:order.version,tableId:dest.id,destinationOrderId:dest.occupant?.id,
        destinationVersion:dest.occupant?.version,items:selected.map(i => ({itemId:i.id,quantity:counts[i.id]})),reason,printSlip:sent && slip}));
    }}>
    {active.error && <LoadError error={active.error} retry={active.reload} />}
    <Field label="Destination table"><select required value={table} onChange={e=>setTable(e.target.value)}>
      <option value="">{active.loading ? 'Loading tables...' : targets.length ? 'Choose table' : 'No eligible tables'}</option>
      {targets.map(t=><option key={t.id} value={t.id}>{t.section} / {t.name} - {t.occupant?.order_number || 'Available'}</option>)}
    </select></Field>
    <Field label="Find items"><input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Item, variant or note" /></Field>
    <div className="move-list">{visible.map(i=>{
      const qty=counts[i.id] || 0;
      const set=(n:number)=>setCounts(prev=>({...prev,[i.id]:Math.min(i.quantity,Math.max(0,Math.trunc(n)||0))}));
      return <div key={i.id} className="move-row"><div>
        <strong>{itemName(i)} {i.variant}</strong>
        <small>{[i.quantity+' available',i.sent_quantity?'Sent':'Unsent',i.non_chargeable?'NC':'',...(i.modifiers||[]).map(m=>typeof m==='string'?m:m.name),i.notes].filter(Boolean).join(' / ')}</small>
      </div><div className="move-step">
        <button type="button" disabled={!qty} aria-label={'Decrease '+itemName(i)} onClick={()=>set(qty-1)}>-</button>
        <input aria-label={'Move '+itemName(i)} type="number" min={0} max={i.quantity} value={qty || ''} placeholder="0" onChange={e=>set(e.target.valueAsNumber)} />
        <button type="button" disabled={qty>=i.quantity} aria-label={'Increase '+itemName(i)} onClick={()=>set(qty+1)}>+</button>
      </div></div>;
    })}{!visible.length && <p>No matching items</p>}</div>
    <p role="status">{total} selected {dest && ' to '+dest.name + (dest.occupant?' (merge into '+dest.occupant.order_number+')':'')}</p>
    {sent && can('PRINT') && <CheckField label="Print transfer slip for sent items" checked={slip} onChange={setSlip}/>}
  </ReasonDialog>;
}

function TransferDialog({ order, catalog, onClose, onSaved }: Omit<EditProps, 'onConflict'> & { catalog: Catalog }) {
  const [table, setTable] = useState('');
  const availableTables = catalog.tables.filter(t => !t.active_order_id && t.id !== order.table_id);
  const groupedTables = new Map<string, typeof availableTables>();
  availableTables.forEach(row => { const section = row.section?.trim() || 'Tables'; groupedTables.set(section, [...(groupedTables.get(section) || []), row]); });
  const groups = [...groupedTables.entries()].sort(([left], [right]) => left.localeCompare(right, undefined, { sensitivity: 'base' }));
  return <ReasonDialog title="Move to another table" text="The destination must be available in this outlet. The move is recorded in the audit trail." onClose={onClose} onConfirm={async reason => { if (!table) throw new Error('Choose a destination table.'); onSaved(await api.transfer(order.id, order.version, table, reason)); }}><Field label="Destination table"><select required value={table} onChange={e => setTable(e.target.value)}><option value="">Select table</option>{groups.map(([section, sectionTables]) => <optgroup key={section} label={section}>{sectionTables.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}</optgroup>)}</select></Field></ReasonDialog>;
}
function SplitDialog({ order, catalog, onClose, onSaved, onConflict }: EditProps & { catalog?: Catalog }) {
  const format = useMoney(); const { outletId, can, session } = useWorkspace(); const chargeState = useLoad(() => api.billChargeMasters(outletId), [outletId]); const lines = order.items.filter(activeLine); const editingBill = order.bills?.find(bill => bill.status === 'EDITING'); const [count, setCount] = useState(1); const [allocation, setAllocation] = useState<Record<string, number[]>>(() => Object.fromEntries(lines.map(l => [l.id, [l.quantity]]))); const action = useAction(onConflict);
  const [billingMode, setBillingMode] = useState<'ITEMS' | 'MENU_GROUP'>('ITEMS');
  const [discountType, setDiscountType] = useState<'AMOUNT' | 'PERCENT'>('AMOUNT'); const [discountValue, setDiscountValue] = useState(String(editingBill?.discount ?? order.discount ?? 0)); const [chargeIds, setChargeIds] = useState<string[]>(() => editingBill?.extra_charges?.map(charge=>charge.masterId) ?? []); const [chargeToAdd, setChargeToAdd] = useState('');
  const chargeMasters = (chargeState.data ?? []).filter(charge => charge.active);
  useEffect(() => {
    if (editingBill || chargeState.loading || !chargeState.data) return;
    setChargeIds(current => current.length ? current : chargeMasters.filter(charge => charge.rate != null).map(charge => charge.id));
  }, [chargeState.loading, chargeState.data, editingBill]);
  const itemSubtotal = lines.reduce((sum,line)=>sum+number(line.unit_price)*line.quantity,0);
  const discountLimit = discountLimitAmount(session.user, itemSubtotal);
  const discountAmountPreview = discountType === 'PERCENT' ? Math.round(itemSubtotal * 100 * Number(discountValue || 0) / 100) / 100 : Number(discountValue || 0);
  const discountValid = discountAmountPreview <= Math.max(discountLimit,number(order.discount)) + 0.005;
  const groupedLines = new Map<string, { id: string; name: string; items: OrderItem[] }>();
  for (const line of lines) {
    const menuItem = catalog?.items.find(item => item.id === line.menu_item_id);
    const category = catalog?.categories.find(item => item.id === (line.category_id || menuItem?.category_id));
    const menuGroup = catalog?.groups?.find(item => item.id === (line.menu_group_id || category?.group_id));
    const id = line.menu_group_id || menuGroup?.id || '__unassigned__';
    const bucket = groupedLines.get(id) || { id, name: line.menu_group_name || menuGroup?.name || 'Unassigned group', items: [] };
    bucket.items.push(line);
    groupedLines.set(id, bucket);
  }
  const menuGroupOrder = new Map((catalog?.groups || []).map((menuGroup, index) => [menuGroup.id, index]));
  const groupBills = [...groupedLines.values()].sort((left, right) =>
    (menuGroupOrder.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (menuGroupOrder.get(right.id) ?? Number.MAX_SAFE_INTEGER));
  const groupSplitValid = !!catalog && groupBills.length > 0 && groupBills.reduce((sum, group) => sum + group.items.reduce((quantity, line) => quantity + line.quantity, 0), 0) === lines.reduce((sum, line) => sum + line.quantity, 0);
  const itemSplitValid = lines.every(l => (allocation[l.id] || []).reduce((s, n) => s + n, 0) === l.quantity && (allocation[l.id] || []).every(n => Number.isFinite(n) && n >= 0 && Number.isInteger(n))) && Array.from({ length: count }, (_, i) => lines.some(l => (allocation[l.id] || [])[i] > 0)).every(Boolean);
  const valid = billingMode === 'MENU_GROUP' ? groupSplitValid : itemSplitValid;
  const allNc = lines.length > 0 && lines.every(line => line.non_chargeable);
  const [ncBill, setNcBill] = useState(allNc);
   const submit = (event: FormEvent<HTMLFormElement>) => {
     event.preventDefault();
     if (!valid) return;
     const groups = billingMode === 'MENU_GROUP' ? groupBills.map(group => ({
       items: group.items.map(line => ({ itemId: line.id, quantity: line.quantity })),
     })) : count === 1 ? undefined : Array.from({ length: count }, (_, i) => ({
       items: lines.filter(line => allocation[line.id][i] > 0).map(line => ({ itemId: line.id, quantity: allocation[line.id][i] })),
     }));
     void action.run(async () => { onSaved(await api.createBills(order.id, order.version, groups, ncBill && count === 1,
       { discountType, discountValue: Number(discountValue), extraChargeIds: !ncBill ? chargeIds : [] })); onClose(); });
   };
   return <Modal title={editingBill ? `Update bill #${editingBill.bill_number}` : 'Create bill'}
     subtitle={editingBill ? `Saving keeps bill #${editingBill.bill_number}.` : 'Create one bill, or allocate exact item quantities across separate bills.'}
     onClose={onClose} wide noClose={action.busy}>
     <form onSubmit={submit}>
       <fieldset disabled={action.blocked}>
         {allNc && <div className="kot-send-options"><strong>Bill type</strong>
           <label><input type="radio" name="bill-type" checked={ncBill} onChange={() => { setNcBill(true); setCount(1); setAllocation(Object.fromEntries(lines.map(line => [line.id, [line.quantity]]))); }} /> NC bill (zero amount)</label>
           <label><input type="radio" name="bill-type" checked={!ncBill} onChange={() => setNcBill(false)} /> Split NC items</label>
         </div>}
         {!editingBill && !allNc && <div className="tabs split-mode-tabs" aria-label="Bill split method">
           <button type="button" className={billingMode === 'ITEMS' ? 'active' : ''} aria-pressed={billingMode === 'ITEMS'} onClick={() => setBillingMode('ITEMS')}>Split by items</button>
           <button type="button" className={billingMode === 'MENU_GROUP' ? 'active' : ''} aria-pressed={billingMode === 'MENU_GROUP'} disabled={!catalog} onClick={() => setBillingMode('MENU_GROUP')}>Group-wise bill</button>
         </div>}
         {billingMode === 'ITEMS' && <div className="split-heading">
           <Field label="Number of bills"><select value={count} disabled={ncBill || !!editingBill} onChange={event => { const next = Number(event.target.value); setCount(next); setAllocation(Object.fromEntries(lines.map(line => [line.id, Array.from({ length: next }, (_, i) => i === 0 ? line.quantity : 0)]))); }}>
             {[1, 2, 3, 4, 5, 6].map(value => <option key={value} value={value}>{value === 1 ? 'One bill for the table' : `${value} separate bills`}</option>)}
           </select></Field>
           <div className="split-total"><small>Order total</small><strong>{format(order.total)}</strong></div>
         </div>}
       {billingMode === 'MENU_GROUP' && <section className="group-bill-preview"><div><h3>Group-wise bill preview</h3><p>One bill will be created for each group with items in this order. Empty groups are skipped.</p></div>{groupBills.length ? <ul>{groupBills.map(group => <li key={group.id}><div><strong>{group.name}</strong><span>{group.items.map(line => `${line.quantity} × ${itemName(line)}`).join(' · ')}</span></div><Badge>{group.items.length} {group.items.length === 1 ? 'item' : 'items'}</Badge></li>)}</ul> : <p className="muted">{catalog ? 'No menu groups could be matched to these items.' : 'Loading menu groups…'}</p>}<p className="small-text muted">Discounts and tax are allocated across the bills. Selected service charges are calculated separately for each bill.</p></section>}
         {!ncBill && <section className="bill-options-panel"><h3>Bill adjustments</h3>
           {billingMode === 'ITEMS' && count === 1 && (can('DISCOUNT') ? <div className="form-grid"><Field label="Discount type"><select value={discountType} onChange={event => setDiscountType(event.target.value as 'AMOUNT'|'PERCENT')}><option value="AMOUNT">Amount</option><option value="PERCENT">Percentage</option></select></Field><Field label={discountType === 'PERCENT' ? `Discount (%) · max ${discountInputMaximum(session.user, itemSubtotal, 'PERCENT', number(order.discount))}%` : `Discount amount · max ₹${Math.max(discountLimit,number(order.discount)).toFixed(2)}`}><input type="number" min="0" max={discountInputMaximum(session.user, itemSubtotal, discountType, number(order.discount))} step="0.01" value={discountValue} onChange={event => setDiscountValue(event.target.value)} /></Field></div> : <p className="small-text muted">Discount already applied to this order: {format(order.discount)}.</p>)}
           {billingMode === 'ITEMS' && count === 1 && !discountValid && <p className="field-error" role="alert">This login’s discount limit is {discountLimitText(session.user)}.</p>}
           <Field label="Add a service charge"><div className="form-grid"><select aria-label="Choose service charge" value={chargeToAdd} disabled={!chargeMasters.some(charge => charge.active && charge.rate != null)} onChange={event => setChargeToAdd(event.target.value)}><option value="">{chargeState.loading ? 'Loading service charges…' : chargeMasters.some(charge => charge.active && charge.rate != null) ? 'Select service charge' : 'No service charges configured'}</option>{chargeMasters.filter(charge=>charge.active && charge.rate != null && !chargeIds.includes(charge.id)).map(charge=><option key={charge.id} value={charge.id}>{charge.name} · {charge.rate}%</option>)}</select><Button type="button" className="secondary" disabled={!chargeToAdd} onClick={()=>{setChargeIds(ids=>[...ids,chargeToAdd]);setChargeToAdd('');}}>Add service charge</Button></div></Field>
           {!!chargeIds.length && <div className="selected-bill-charges">{chargeIds.map(id=>{const charge=chargeMasters.find(item=>item.id===id);return charge?<div key={id}><span>{charge.name} · {charge.rate}%</span><strong>{billingMode === 'MENU_GROUP' ? 'Calculated per group bill' : format((Math.max(0,itemSubtotal-discountAmountPreview)*Number(charge.rate||0))/100)}</strong><button type="button" className="text-button danger-text" onClick={()=>setChargeIds(ids=>ids.filter(value=>value!==id))}>Remove</button></div>:null})}</div>}
           <p className="small-text muted">Active service charges are selected by default. Remove any that do not apply. Rates use the discounted item subtotal before GST{billingMode === 'MENU_GROUP' || count > 1 ? ' and are calculated separately for each bill' : ''}.</p>
         </section>}
         {billingMode === 'ITEMS' && <div className="table-scroll"><table className="data-table split-table"><thead><tr><th>Dish</th><th>Ordered</th>{Array.from({ length: count }, (_, i) => <th key={i}>Bill {i + 1}</th>)}<th>Left</th></tr></thead>
           <tbody>{lines.map(line => { const quantities = allocation[line.id] || [line.quantity]; const left = line.quantity - quantities.reduce((sum, value) => sum + value, 0); return <tr key={line.id}>
             <td>{itemName(line)}{line.variant && <small>{line.variant}</small>}</td><td>{line.quantity}</td>
             {quantities.map((quantity, i) => <td key={i}><input aria-label={`${itemName(line)}, bill ${i + 1} quantity`} type="number" required min={0} max={line.quantity} step={1} value={quantity} onChange={event => setAllocation(current => ({ ...current, [line.id]: (current[line.id] || [line.quantity]).map((value, index) => index === i ? Number(event.target.value) : value) }))} /></td>)}
             <td className={left ? 'danger-text' : 'success-text'}>{left}</td></tr>; })}</tbody>
         </table></div>}
         {!valid && <div className="notice warning">Allocate every item exactly once, with at least one item in each bill.</div>}
         <p className="muted small-text">{editingBill ? `Saving updates bill #${editingBill.bill_number} with the same number and records the change in history.` : 'Discounts and taxes are allocated by the server, with rounding reconciled across bills.'}</p>
       </fieldset>
       {action.feedback}
       <div className="modal-actions"><Button type="button" className="subtle" onClick={onClose} disabled={action.busy}>Back to order</Button>
         <Button busy={action.busy} disabled={action.blocked || !valid || !discountValid}>{editingBill ? 'Save changes to bill #' + editingBill.bill_number : billingMode === 'MENU_GROUP' ? `Confirm & create ${groupBills.length} group ${groupBills.length === 1 ? 'bill' : 'bills'}` : 'Create ' + (count === 1 ? 'bill' : count + ' bills')} <ReceiptText size={17} /></Button>
       </div>
     </form>
   </Modal>;
}
