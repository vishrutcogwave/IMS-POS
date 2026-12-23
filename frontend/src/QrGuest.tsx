import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, LogOut, Minus, Plus, ReceiptText, Search, CupSoda, Pizza, Trash2, X } from 'lucide-react';
import { Button, Field, Modal, money } from './ui';
import { MenuItemImage } from './MenuItemImage';
import { ScrollTabs, returnToMenu } from './ScrollTabs';
import type { PriceOption } from './types';

type Item = {
  id: string;
  group_id: string;
  group_name: string;
  category_id: string;
  category_name: string;
  category_sort_order: number;
  category_image_id?: string | null;
  name: string;
  image_id?: string | null;
  description: string;
  price: number | string;
  available: boolean;
  variants: PriceOption[];
  modifiers: PriceOption[];
};
type CustomerPage = { instagramUrl?: string; facebookUrl?: string; whatsappUrl?: string; images?: { id: string; sort_order: number }[] };
type TableInfo = { ordering_closed?: boolean; table_name: string; table_section?: string; outlet_name: string; restaurant_name: string; currency: string; items: Item[]; customer_page?: CustomerPage };
type CartLine = { key: string; menuItemId: string; categoryId: string; groupId: string; quantity: number; variant: string; modifiers: string[]; notes?: string };
type Cart = Record<string, CartLine>;
type GuestRequest = { id: string; type: 'ORDER' | 'BILL'; status: string; reason: string; created_at: string; items: { name: string; quantity: number; variant?: string; modifiers?: { name: string }[]; declined_quantity?: number; decline_reason?: string }[] };
type MenuCategory = { id: string; name: string; sortOrder: number; imageId?: string | null; items: Item[] };
type MenuGroup = { id: string; name: string; categories: MenuCategory[] };

function CustomerPageShowcase({ page, token, outletName }: { page?: CustomerPage; token: string; outletName: string }) {
  const images = page?.images || [];
  const [active, setActive] = useState(0);
  const [portrait, setPortrait] = useState(false);
  useEffect(() => { setActive(0); }, [token, images.length]);
  if (!images.length && !page?.instagramUrl && !page?.facebookUrl && !page?.whatsappUrl) return null;
  const move = (delta: number) => setActive(index => (index + delta + images.length) % images.length);
  return <section className="customer-showcase" aria-label={`${outletName} highlights`}>
    {images.length > 0 && <div className={`customer-showcase-slider${portrait ? " portrait" : ""}`}>
      <img key={images[active]?.id} onLoad={event => setPortrait(event.currentTarget.naturalHeight > event.currentTarget.naturalWidth)} src={`/api/qr/public/${encodeURIComponent(token)}/customer-page/images/${images[active]?.id}`} alt={`${outletName} highlight ${active + 1}`} />
      {images.length > 1 && <>
        <button type="button" className="customer-slide-arrow previous" aria-label="Previous photo" onClick={() => move(-1)}>‹</button>
        <button type="button" className="customer-slide-arrow next" aria-label="Next photo" onClick={() => move(1)}>›</button>
        <div className="customer-slide-dots" role="tablist" aria-label="Choose a photo">{images.map((image, index) => <button key={image.id} type="button" role="tab" aria-label={`Show photo ${index + 1}`} aria-selected={active === index} className={active === index ? 'active' : ''} onClick={() => setActive(index)} />)}</div>
      </>}
    </div>}
    {(page?.instagramUrl || page?.facebookUrl || page?.whatsappUrl) && <nav className="customer-social-links" aria-label="Social media">
      <span>Follow us</span>
      {page.instagramUrl && <a href={page.instagramUrl} target="_blank" rel="noopener noreferrer" aria-label="Open Instagram profile"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle className="social-icon-dot" cx="17.5" cy="6.8" r="1"/></svg></a>}
      {page.facebookUrl && <a href={page.facebookUrl} target="_blank" rel="noopener noreferrer" aria-label="Open Facebook page"><svg viewBox="0 0 24 24" aria-hidden="true"><path className="facebook-mark" d="M14.1 21v-8.2h2.8l.4-3.2h-3.2V7.5c0-.9.3-1.5 1.6-1.5h1.7V3.1c-.3 0-1.3-.1-2.5-.1-2.5 0-4.2 1.5-4.2 4.3v2.3H8v3.2h2.8V21z"/></svg></a>}
      {page.whatsappUrl && <a className="whatsapp-social-link" href={page.whatsappUrl} target="_blank" rel="noopener noreferrer" aria-label="Open WhatsApp chat"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.4 11.7a8.4 8.4 0 0 1-12.3 7.5L3 20l.9-5a8.4 8.4 0 1 1 16.5-3.3Z"/><path d="M8.4 7.8c-.3-.6-.6-.6-.9-.6h-.7c-.2 0-.6.1-.9.4-.3.4-1.1 1.1-1.1 2.7s1.2 3.1 1.4 3.3c.2.2 2.3 3.7 5.7 5 .7.3 1.3.5 1.7.6.7.2 1.4.2 1.9.1.6-.1 1.8-.7 2.1-1.4.3-.7.3-1.3.2-1.4-.1-.1-.3-.2-.7-.4l-2-.9c-.3-.1-.5-.2-.7.2-.2.3-.8.9-1 1.1-.2.2-.4.2-.7.1-.3-.2-1.2-.5-2.3-1.5-.8-.7-1.4-1.6-1.6-1.9-.2-.3 0-.5.1-.6.1-.1.3-.4.5-.5.2-.2.2-.3.3-.5.1-.2 0-.4 0-.5-.1-.1-.7-1.7-1-2.3Z"/></svg></a>}
    </nav>}
  </section>;
}

const call = async <T,>(path: string, method = 'GET', body?: unknown): Promise<T> => {
  const response = await fetch('/api/qr/public/' + path, {
    method,
    credentials: 'include',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof data.message === 'string' ? data.message : `Request failed (${response.status}).`;
    const requestId = typeof data.requestId === 'string' ? data.requestId : '';
    throw new Error(requestId ? `${message} Reference ID: ${requestId}.` : message);
  }
  return data as T;
};

export default function QrGuestPage({ token }: { token: string }) {
  const [table, setTable] = useState<TableInfo>();
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [signed, setSigned] = useState(false);
  const [cart, setCart] = useState<Cart>({});
  const [cartMinimized, setCartMinimized] = useState(true);
  const cartPanel = useRef<HTMLElement>(null);
  const cartButton = useRef<HTMLButtonElement>(null);
  const [selectedItem, setSelectedItem] = useState<Item>();
  const [selectedVariant, setSelectedVariant] = useState('');
  const [selectedModifiers, setSelectedModifiers] = useState<string[]>([]);
  const [selectedQuantity, setSelectedQuantity] = useState(1);
  const [search, setSearch] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const menuAnchor = useRef<HTMLDivElement>(null);
  const [currentSection, setCurrentSection] = useState<{ group: string; category: string } | null>(null);
  const [requests, setRequests] = useState<GuestRequest[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    try {
      const info = await call<TableInfo>(token);
      setTable(info);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'This table link is unavailable.');
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const timer = setInterval(() => {
      void call<TableInfo>(token).then(setTable).catch(() => { /* Keep the current menu during a temporary connection failure. */ });
    }, 15000);
    return () => clearInterval(timer);
  }, [token]);

  useEffect(() => {
    let active = true;
    setSigned(false);
    setName('');
    setRequests([]);
    void call<{ authenticated: boolean; name?: string }>(token + '/session').then(session => {
      if (!active || !session.authenticated) return;
      setName(session.name || '');
      setSigned(true);
    }).catch(() => {
      // An expired or missing guest session should show the normal welcome form.
    });
    return () => { active = false; };
  }, [token]);

  const refreshRequests = useCallback(async () => {
    try {
      setRequests(await call<GuestRequest[]>('requests'));
    } catch {
      // The guest has not entered their details yet.
    }
  }, []);

  useEffect(() => {
    if (!signed) return;
    void refreshRequests();
    const timer = setInterval(() => void refreshRequests(), 5000);
    return () => clearInterval(timer);
  }, [signed, refreshRequests]);

  const menuGroups = useMemo<MenuGroup[]>(() => {
    const groups = new Map<string, Map<string, MenuCategory>>();
    for (const item of table?.items || []) {
      if (!groups.has(item.group_id)) groups.set(item.group_id, new Map());
      const categories = groups.get(item.group_id)!;
      if (!categories.has(item.category_id)) categories.set(item.category_id, { id: item.category_id, name: item.category_name, sortOrder: Number(item.category_sort_order || 0), imageId: item.category_image_id, items: [] });
      categories.get(item.category_id)!.items.push(item);
    }
    return [...groups.entries()].map(([groupId, categories]) => {
      const items = [...categories.values()].map(category => ({
        ...category,
        items: category.items.sort((left, right) => left.name.localeCompare(right.name)),
      })).sort((left, right) => left.sortOrder - right.sortOrder || left.name.localeCompare(right.name));
      return { id: groupId, name: items[0]?.items[0]?.group_name || 'Menu', categories: items };
    }).sort((left, right) => left.name.localeCompare(right.name));
  }, [table?.items]);

  const visibleGroups = useMemo(() => menuGroups
    .filter(group => !selectedGroupId || group.id === selectedGroupId)
    .map(group => ({ ...group, categories: group.categories.filter(category => !selectedCategoryId || category.id === selectedCategoryId)
      .map(category => ({ ...category, items: category.items.filter(item => {
        const query = search.trim().toLocaleLowerCase();
        return !query || [item.name, item.description, item.category_name, item.group_name, ...(item.variants || []).map(option => option.name), ...(item.modifiers || []).map(option => option.name)].some(value => value?.toLocaleLowerCase().includes(query));
      }) })).filter(category => category.items.length > 0) }))
    .filter(group => group.categories.length > 0), [menuGroups, selectedGroupId, selectedCategoryId, search]);
  const visibleDishCount = visibleGroups.reduce((count, group) => count + group.categories.reduce((sum, category) => sum + category.items.length, 0), 0);

  useEffect(() => {
    if (!signed) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const menu = menuAnchor.current?.parentElement;
      const controls = menu?.querySelector('.qr-menu-controls');
      if (!menu || !controls) return;
      const threshold = controls.getBoundingClientRect().bottom + 12;
      const sections = [...menu.querySelectorAll<HTMLElement>('[data-menu-category]')];
      const current = sections.filter(section => section.getBoundingClientRect().top <= threshold).at(-1);
      const next = current ? { group: current.dataset.menuGroup || '', category: current.dataset.menuCategory || '' } : null;
      setCurrentSection(previous => previous?.group === next?.group && previous?.category === next?.category ? previous : next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    return () => { window.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); if (frame) cancelAnimationFrame(frame); };
  }, [signed, visibleGroups]);

  const signIn = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await call(token + '/session', 'POST', { name, mobile });
      setSigned(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not continue.');
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    setError('');
    try {
      await call(`${encodeURIComponent(token)}/session`, 'DELETE', {});
      setSigned(false);
      setName('');
      setMobile('');
      setRequests([]);
      setCart({});
      setCartMinimized(false);
      setNotice('You have been signed out. Enter your details to continue again.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not sign out. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const cartLines = Object.values(cart).filter(line => line.quantity > 0);
  const quantity = cartLines.reduce((sum, line) => sum + line.quantity, 0);
  useEffect(() => { if (quantity === 0) setCartMinimized(true); }, [quantity]);
  useEffect(() => {
    if (!quantity || cartMinimized) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    cartPanel.current?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setCartMinimized(true);
      if (event.key !== 'Tab') return;
      const controls = [...(cartPanel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)') || [])];
      if (!controls.length) { event.preventDefault(); return; }
      if (event.shiftKey && (document.activeElement === controls[0] || document.activeElement === cartPanel.current)) { event.preventDefault(); controls.at(-1)?.focus(); }
      else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0].focus(); }
    };
    document.addEventListener('keydown', handleKey);
    return () => { document.removeEventListener('keydown', handleKey); document.body.style.overflow = overflow; requestAnimationFrame(() => (previous?.isConnected ? previous : cartButton.current)?.focus({ preventScroll: true })); };
  }, [!!quantity, cartMinimized]);
  const cartItems = cartLines.map(line => ({ line, item: table?.items.find(item => item.id === line.menuItemId && item.category_id === line.categoryId && item.group_id === line.groupId) })).filter((entry): entry is { line: CartLine; item: Item } => !!entry.item);
  useEffect(() => {
    if (!table) return;
    const visible = new Set(table.items.map(item => item.id + ":" + item.category_id + ":" + item.group_id));
    const missing = Object.values(cart).filter(line => !visible.has(line.menuItemId + ":" + line.categoryId + ":" + line.groupId));
    if (!missing.length) return;
    setCart(current => Object.fromEntries(Object.entries(current).filter(([, line]) => visible.has(line.menuItemId + ":" + line.categoryId + ":" + line.groupId))));
    setNotice('An item in your cart is no longer available and was removed. Please review your cart.');
  }, [table, cart]);
  const priceFor = (item: Item, variant: string, modifiers: string[]) => {
    const variantPrice = variant ? item.variants?.find(option => option.name === variant)?.price : undefined;
    return Number(variantPrice ?? item.price) + modifiers.reduce((sum, name) => sum + Number(item.modifiers?.find(option => option.name === name)?.price || 0), 0);
  };
  const total = cartItems.reduce((sum, { line, item }) => sum + line.quantity * priceFor(item, line.variant, line.modifiers), 0);
  const orderAccepted = requests.some(request => request.type === 'ORDER' && ['ACCEPTED', 'COMPLETED'].includes(request.status));
  const lastOrderRequestAt = Math.max(0, ...requests.filter(request => request.type === 'ORDER').map(request => Date.parse(request.created_at) || 0));
  const lastCompletedBillRequestAt = Math.max(0, ...requests.filter(request => request.type === 'BILL' && request.status === 'COMPLETED').map(request => Date.parse(request.created_at) || 0));
  const billAlreadyRequested = requests.some(request => request.type === 'BILL' && ['PENDING', 'ACCEPTED'].includes(request.status)) || lastCompletedBillRequestAt >= lastOrderRequestAt;
  const lineKey = (itemId: string, variant: string, modifiers: string[], categoryId: string, groupId: string) => JSON.stringify([itemId, categoryId, groupId, variant, [...modifiers].sort()]);
  const addToCart = (item: Item, variant = '', modifiers: string[] = [], count = 1) => {
    const key = lineKey(item.id, variant, modifiers, item.category_id, item.group_id);
    setCart(current => {
      const target = current[key]?.notes?.trim() ? key + ':plain' : key;
      return { ...current, [target]: { key: target, menuItemId: item.id, categoryId: item.category_id, groupId: item.group_id, quantity: (current[target]?.quantity || 0) + count, variant, modifiers: [...modifiers] } };
    });
  };
  const changeQuantity = (key: string, delta: number) => setCart(current => {
    const next = { ...current }; const line = next[key]; if (!line) return current;
    const count = line.quantity + delta;
    if (count <= 0) delete next[key]; else next[key] = { ...line, quantity: count };
    return next;
  });
  const removeCartItem = (key: string) => setCart(current => { const next = { ...current }; delete next[key]; return next; });
  const updateNotes = (key: string, notes: string) => setCart(current => {
    const line = current[key];
    if (!line) return current;
    return { ...current, [key]: { ...line, notes } };
  });
  const chooseItem = (item: Item) => {
    if (item.variants?.length || item.modifiers?.length) {
      setSelectedItem(item); setSelectedVariant(item.variants?.[0]?.name || ''); setSelectedModifiers([]); setSelectedQuantity(1);
    } else addToCart(item);
  };

  const submitOrder = async () => {
    if (!quantity) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await call<{ id: string }>('requests', 'POST', { type: 'ORDER', items: cartLines.map(line => ({ menuItemId: line.menuItemId, categoryId: line.categoryId, groupId: line.groupId, quantity: line.quantity, variant: line.variant, modifiers: line.modifiers, notes: (line.notes || '').trim() })) });
      setCart({});
      setNotice('Order sent to staff for acceptance. The kitchen will receive it after staff accepts and sends the KOT.');
      await refreshRequests();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send your order.');
    } finally {
      setBusy(false);
    }
  };

  const requestBill = async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await call('requests', 'POST', { type: 'BILL' });
      setNotice('Bill requested. A staff member will prepare it and bring it to your table.');
      await refreshRequests();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not request the bill.');
    } finally {
      setBusy(false);
    }
  };

  if (!table && !error) return <div className="qr-guest-shell"><p>Opening table menu…</p></div>;
  return <main className="qr-guest-shell">
    <header className="qr-guest-header"><div className="qr-restaurant-mark" aria-hidden="true">{(table?.restaurant_name || 'R').slice(0, 1).toLocaleUpperCase()}</div><div className="qr-restaurant-copy"><span className="eyebrow">{table?.restaurant_name || 'RESTAURANT'}</span><h1>{table?.outlet_name || 'Menu'}</h1><p>Freshly prepared, just for you</p></div>{table && <span className="qr-table-pill">{table.table_section ? `${table.table_section} · ` : ''}Table {table.table_name}</span>}{signed && <button type="button" className="qr-guest-logout" onClick={() => void signOut()} disabled={busy}><LogOut size={16} /><span>Sign out</span></button>}</header>
    {table?.ordering_closed && <p className="notice warning" role="status">Ordering is currently closed. You can still browse the menu.</p>}
    <CustomerPageShowcase page={table?.customer_page} token={token} outletName={table?.outlet_name || 'Our outlet'} />
    {error && <div className="notice error" role="alert">{error}</div>}
    {notice && <div className="notice success" role="status">{notice}</div>}
    {!signed ? <form className="card qr-guest-card" onSubmit={event => void signIn(event)}>
      <span className="eyebrow">YOUR TABLE, YOUR MENU</span><h2>Welcome</h2><p>Tell us who’s dining. Then explore the menu and send your order to our team.</p>
      <label className="field"><span>Your name</span><input value={name} onChange={event => setName(event.target.value)} autoComplete="name" required maxLength={120} /></label>
      <label className="field"><span>Mobile number</span><input value={mobile} onChange={event => setMobile(event.target.value)} inputMode="tel" autoComplete="tel" required minLength={7} maxLength={40} /></label>
      <button className="button full" disabled={busy}>{busy ? 'Please wait…' : 'Continue to menu'}</button>
    </form> : <>
      <section className="qr-guest-card card">
        <div className="qr-menu-title"><div><span className="eyebrow">MADE WITH CARE</span><h2>Explore the menu</h2><p>{table?.ordering_closed ? 'Ordering is closed.' : orderAccepted ? 'Your order is accepted. You can add more items anytime, or request your bill.' : 'Find a favourite or browse by category.'}</p></div>{orderAccepted && !billAlreadyRequested && <button className="button secondary qr-bill-button" onClick={() => void requestBill()} disabled={busy || table?.ordering_closed}><ReceiptText size={16} />Get the bill</button>}</div>
        <div ref={menuAnchor} className="menu-controls-anchor" />
        <div className="qr-menu-controls">
          <label className="qr-menu-search"><Search size={18} /><input type="search" aria-label="Search menu" value={search} onChange={event => { setSearch(event.target.value); setSelectedGroupId(''); setSelectedCategoryId(''); returnToMenu(menuAnchor.current); }} placeholder="Search dishes, categories…" autoComplete="off" />{search && <button type="button" aria-label="Clear search" onClick={() => setSearch('')}><X size={17} /></button>}</label>
          {menuGroups.length > 0 && <ScrollTabs className="qr-menu-group-nav" label="Menu groups">
            <button type="button" className={!selectedGroupId ? 'active' : ''} aria-pressed={!selectedGroupId} onClick={() => { setSelectedGroupId(''); setSelectedCategoryId(''); returnToMenu(menuAnchor.current); }}>All groups</button>
            {menuGroups.map(group => <button key={group.id} type="button" className={selectedGroupId === group.id ? 'active' : ''} aria-pressed={selectedGroupId === group.id} aria-current={!selectedGroupId && currentSection?.group === group.id ? 'location' : undefined} onClick={() => { setSelectedGroupId(group.id); setSelectedCategoryId(''); returnToMenu(menuAnchor.current); }}>{group.name}</button>)}
          </ScrollTabs>}
          {menuGroups.length > 0 && <ScrollTabs className="qr-menu-category-nav" label="Menu categories">
            <button type="button" className={!selectedCategoryId ? 'active' : ''} aria-pressed={!selectedCategoryId} onClick={() => { setSelectedCategoryId(''); returnToMenu(menuAnchor.current); }}>All categories</button>
            {menuGroups.filter(group => !selectedGroupId || group.id === selectedGroupId).flatMap(group => group.categories.map(category => <button key={`${group.id}-${category.id}`} type="button" className={selectedCategoryId === category.id ? 'active' : ''} aria-pressed={selectedCategoryId === category.id} aria-current={!selectedCategoryId && currentSection?.group === group.id && currentSection.category === category.id ? 'location' : undefined} onClick={() => { setSelectedCategoryId(category.id); returnToMenu(menuAnchor.current); }}>{category.name}</button>))}
          </ScrollTabs>}
        </div>
        {menuGroups.length > 0 && <p className="qr-menu-count" aria-live="polite">Showing {visibleDishCount} {visibleDishCount === 1 ? 'dish' : 'dishes'}</p>}
        {visibleGroups.length ? visibleGroups.map(group => <section className="qr-menu-group" id={`qr-menu-group-${group.id}`} key={group.id}>
          <h3>{group.name}</h3>
          {group.categories.map(category => <section className="qr-menu-category" data-menu-group={group.id} data-menu-category={category.id} id={`qr-menu-category-${group.id}-${category.id}`} key={category.id}>
          <div className="qr-category-heading"><h4>{category.name}</h4>{category.imageId && <img className="qr-category-image" loading="lazy" src={`/api/qr/public/${encodeURIComponent(token)}/images/CATEGORY/${category.imageId}`} alt={`${category.name} category`} />}</div>
            {category.items.map(item => <article className="qr-menu-item" key={item.id}>
              <MenuItemImage className="qr-menu-item-image" src={item.image_id ? `/api/qr/public/${encodeURIComponent(token)}/images/ITEM/${item.image_id}` : null} alt={item.name} />
              <div className="qr-menu-item-info"><strong>{item.name}</strong>{item.description && <p>{item.description}</p>}
                <div className="qr-menu-item-bottom"><b>{money(item.variants?.length ? Math.min(...item.variants.map(option => Number(option.price))) : item.price, table?.currency || 'INR')}{item.variants?.length ? <small className="qr-price-from"> · variants</small> : null}</b>{item.available ? (item.variants?.length || item.modifiers?.length ? <button type="button" className="qr-add-button" onClick={() => chooseItem(item)}><Plus size={16} />Choose options</button> : cart[lineKey(item.id, '', [], item.category_id, item.group_id)]?.quantity ? <div className="qr-quantity"><button type="button" aria-label={`Remove one ${item.name}`} onClick={() => changeQuantity(lineKey(item.id, '', [], item.category_id, item.group_id), -1)}><Minus size={16} /></button><span aria-live="polite">{cart[lineKey(item.id, '', [], item.category_id, item.group_id)]?.quantity || 0}</span><button type="button" aria-label={`Add one ${item.name}`} onClick={() => changeQuantity(lineKey(item.id, '', [], item.category_id, item.group_id), 1)}><Plus size={16} /></button></div> : <button type="button" className="qr-add-button" onClick={() => addToCart(item)}><Plus size={16} />Add</button>) : <span className="qr-unavailable">Currently unavailable</span>}</div>
              </div>
            </article>)}
          </section>)}
        </section>) : search ? <p className="qr-menu-no-results">No menu items match “{search}”. Try another name or category.</p> : menuGroups.length ? <p className="qr-menu-no-results">No dishes are available in this section.</p> : <p>No menu items are available at this table yet.</p>}
      </section>
      {quantity > 0 && !cartMinimized && <button type="button" className="qr-cart-scrim" aria-label="Close cart" onClick={() => setCartMinimized(true)} />}
      {quantity > 0 && cartMinimized && <button ref={cartButton} type="button" className="qr-cart-floating-toggle" aria-label={`Open cart with ${quantity} ${quantity === 1 ? 'item' : 'items'}`} onClick={() => setCartMinimized(false)}><MealIcon /><span>Cart</span><b>{quantity}</b><strong>{money(total, table?.currency || 'INR')}</strong></button>}
      {quantity > 0 && <section ref={cartPanel} tabIndex={-1} role={cartMinimized ? undefined : 'dialog'} aria-modal={cartMinimized ? undefined : true} className={`card qr-cart${cartMinimized ? ' minimized' : ''}`} aria-label="Your cart" aria-expanded={!cartMinimized}>
        <div className="qr-cart-heading"><div><span className="eyebrow">YOUR ORDER</span><strong><MealIcon />{quantity} {quantity === 1 ? 'item' : 'items'}</strong></div><span>{cartMinimized ? money(total, table?.currency || 'INR') : 'Review before sending'}</span><button type="button" className="qr-cart-toggle" aria-label={cartMinimized ? 'Expand cart' : 'Close cart'} onClick={() => setCartMinimized(value => !value)}>{cartMinimized ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</button></div>
        {!cartMinimized && <><div className="qr-cart-lines">{cartItems.map(({ item, line }) => <article className="qr-cart-item" key={line.key}>
          <div className="qr-cart-item-copy"><strong>{item.name}</strong><span>{item.group_name} · {item.category_name}</span>{line.variant && <span>{line.variant}</span>}{line.modifiers.length > 0 && <span>+ {line.modifiers.join(', ')}</span>}<span>{money(priceFor(item, line.variant, line.modifiers), table?.currency || 'INR')} each</span></div>
          <label className="qr-cart-instructions">Special instructions (optional)<textarea maxLength={2000} placeholder="e.g. No onions, less spicy" value={line.notes || ''} onChange={event => updateNotes(line.key, event.target.value)} /></label>
          {line.quantity > 1 && <button type="button" className="text-button" onClick={() => setCart(current => {
            const source = current[line.key];
            if (!source || source.quantity < 2) return current;
            const key = line.key + ':' + crypto.randomUUID();
            return { ...current, [line.key]: { ...source, quantity: source.quantity - 1 }, [key]: { ...source, key, quantity: 1 } };
          })}>Separate one portion</button>}
          <div className="qr-cart-item-actions"><div className="qr-quantity"><button type="button" aria-label={`Remove one ${item.name}`} onClick={() => changeQuantity(line.key, -1)}><Minus size={15} /></button><span>{line.quantity}</span><button type="button" aria-label={`Add one ${item.name}`} onClick={() => changeQuantity(line.key, 1)}><Plus size={15} /></button></div>
            <strong>{money(priceFor(item, line.variant, line.modifiers) * line.quantity, table?.currency || 'INR')}</strong><button type="button" className="qr-remove-item" aria-label={`Remove ${item.name} from cart`} title={`Remove ${item.name}`} onClick={() => removeCartItem(line.key)}><Trash2 size={17} /></button></div>
        </article>)}</div>
        <div className="qr-cart-footer"><div><span>Subtotal</span><strong>{money(total, table?.currency || 'INR')}</strong></div><button className="button" onClick={() => void submitOrder()} disabled={busy || table?.ordering_closed}>{busy ? 'Sending your order…' : 'Send order to staff'}<span aria-hidden="true">→</span></button></div></>}
      </section>}
      {selectedItem && <Modal title={selectedItem.name} subtitle={selectedItem.description || 'Choose your preferred options.'} onClose={() => setSelectedItem(undefined)}>
        <form onSubmit={event => { event.preventDefault(); addToCart(selectedItem, selectedVariant, selectedModifiers, selectedQuantity); setSelectedItem(undefined); }}>
          {!!selectedItem.variants?.length && <Field label="Choose a size / variant"><div className="variant-options" role="group" aria-label="Choose a size or variant">{selectedItem.variants.map(option => <button type="button" key={option.name} className={`variant-option ${selectedVariant === option.name ? 'selected' : ''}`} aria-pressed={selectedVariant === option.name} onClick={() => setSelectedVariant(option.name)}><strong>{option.name}</strong><span>{money(option.price, table?.currency || 'INR')}</span></button>)}</div></Field>}
          {!!selectedItem.modifiers?.length && <div className="qr-option-section"><h3>Extras</h3><div className="qr-modifier-options">{selectedItem.modifiers.map(option => <label className={`qr-modifier-option ${selectedModifiers.includes(option.name) ? 'selected' : ''}`} key={option.name}><input type="checkbox" checked={selectedModifiers.includes(option.name)} onChange={event => setSelectedModifiers(current => event.target.checked ? [...current, option.name] : current.filter(name => name !== option.name))} /><span><strong>{option.name}</strong><small>+ {money(option.price, table?.currency || 'INR')}</small></span></label>)}</div></div>}
          <Field label="Quantity"><div className="quantity-picker"><button type="button" aria-label="Decrease quantity" disabled={selectedQuantity <= 1} onClick={() => setSelectedQuantity(value => value - 1)}><Minus size={18} /></button><input type="number" min={1} max={999} step={1} value={selectedQuantity} onChange={event => setSelectedQuantity(Math.max(1, Math.min(999, Number(event.target.value) || 1)))} /><button type="button" aria-label="Increase quantity" disabled={selectedQuantity >= 999} onClick={() => setSelectedQuantity(value => value + 1)}><Plus size={18} /></button></div></Field>
          <div className="modal-actions"><span className="small-text muted">Price per item: {money(priceFor(selectedItem, selectedVariant, selectedModifiers), table?.currency || 'INR')}</span><Button type="submit">Add to cart <Plus size={17} /></Button></div>
        </form>
      </Modal>}
      <section className="card qr-guest-card"><div className="section-heading"><div><h2>Your requests</h2><p>Status updates automatically.</p></div></div>{requests.length ? requests.map(request => <article className="qr-request-status" key={request.id}><strong>{request.type === 'ORDER' ? 'Order' : 'Bill'} · {request.status}</strong>{request.items?.length > 0 && <div className="qr-request-status-items">{request.items.map((item, index) => { const declined = Number(item.declined_quantity || 0); const accepted = Math.max(0, item.quantity - declined); const optionText = [item.variant, item.modifiers?.map(modifier => modifier.name).join(', ')].filter(Boolean).join(' · '); return <div key={index}>{accepted > 0 && <span>{accepted} × {item.name}{optionText ? ` (${optionText})` : ''} · Accepted</span>}{declined > 0 && <span className="declined">{declined} × {item.name} · Declined{item.decline_reason ? ` — ${item.decline_reason}` : ''}</span>}</div>; })}</div>}{request.reason && <span>{request.reason}</span>}</article>) : <p>No requests submitted yet.</p>}</section>
    </>}
    <footer>Ordering requests go to restaurant staff. Payment is handled by staff at your table.</footer>
  </main>;
}

function MealIcon() {
  return <span className="qr-meal-icon" aria-hidden="true"><Pizza size={19} /><CupSoda size={19} /></span>;
}
