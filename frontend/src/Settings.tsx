import { DaySettings } from './BusinessDay';
import { useState } from 'react';
import { SectionPicker, SearchableChoice } from './ResponsiveSections';
import { Building2, ChefHat, FilePenLine, Mail, MapPin, LayoutGrid, Plus, Save, Settings2, ShieldCheck, Store, Trash2, Users, UtensilsCrossed, Printer, ReceiptText, CreditCard, Images } from 'lucide-react';
import { api } from './api';
import { categoryGroupIds, itemCategoryIds } from './types';
import { MasterDelete } from './MasterDelete';
import { StructureDelete } from './StructureDelete';
import type { Branch, Category, MenuGroup, MenuItem, Outlet, OutletNamedMaster, PaymentMethodMaster, Permission, PriceOption, Printer as PrinterEntity, RestaurantTable, Role, Settings, SetupEntity, SetupKind, Steward, User } from './types';
import { discountLimitText } from './discount';
import { Badge, Button, CheckField, Empty, Field, label, LoadError, Loading, Modal, number, PageHeader, PaginatedRows, Refresh, useAction, useLoad, useMoney, useWorkspace } from './ui';

import { ItemWorkbookActions, MenuMasterPage } from './MenuMasters';
import { DayEndEmailSettingsPage } from './DayEndEmailSettings';
import { PrintPoliciesPage } from './PrintPolicies';

function permissionName(permission: Permission) {
  return permission === 'USERS' ? 'View branch users' : permission === 'SUPPLIER_MANAGE' ? 'Manage suppliers' : ({DAY_START:'Start business day',DAY_CLOSE:'Close business day',DAY_CORRECT:'Correct previous-day bar counts (requires bar permissions)',OPEN_BILL:'Open Bill (requires Bill)',BILL_MODIFY:'Modify bills',QR_REQUESTS:'View and handle QR order requests',PURCHASE:'Legacy purchase access',PURCHASE_VIEW:'View purchase orders',PURCHASE_CREATE:'Create purchase orders',PURCHASE_EDIT:'Edit draft purchase orders',PURCHASE_APPROVE:'Approve purchase orders',PURCHASE_RECEIVE:'Receive delivered stock',PURCHASE_RETURN:'Record supplier returns',INVENTORY:'Kitchen inventory access',INVENTORY_MANAGE:'Manage stock in assigned stores',INVENTORY_UPLOAD:'Upload opening stock (Kitchen / Main Bar)',BAR_VIEW:'Main Bar access',BAR_COUNTER:'Bar Counter access',BAR_ISSUE:'Issue bottles (Main Bar)',BAR_RECEIVE:'Acknowledge bar issues',BAR_RETURN:'Return unopened bottles',BAR_CONSUME:'Draft bar day-end',BAR_CONFIRM:'Confirm bar day-end',BAR_EDIT:'Correct bar day-end',BAR_WASTE:'Record counter waste',BAR_REPORT:'Bar reports for assigned areas'} as Partial<Record<Permission,string>>)[permission] || label(permission);
}

function MenuImageControl({ type,id,outletId,imageId,name,onSaved }: { type:'ITEM'|'CATEGORY'; id:string; outletId:string; imageId?:string|null; name:string; onSaved:()=>Promise<void> }) {
  const [busy,setBusy]=useState(false); const [message,setMessage]=useState('');
  const choose=async(file?:File)=>{
    if(!file)return;
    if(file.size>=10*1024*1024){setMessage('Choose an image smaller than 10 MB.');return;}
    if(!['image/jpeg','image/png'].includes(file.type)){setMessage('Choose a PNG or JPEG image.');return;}
    setBusy(true);setMessage('');
    try{await api.uploadMenuImage(type,id,outletId,file);await onSaved();setMessage('Image saved.');}
    catch(error){setMessage(error instanceof Error?error.message:'Image upload failed.');}
    finally{setBusy(false);}
  };
  const remove=async()=>{setBusy(true);setMessage('');try{await api.deleteMenuImage(type,id,outletId);await onSaved();setMessage('Image removed.');}catch(error){setMessage(error instanceof Error?error.message:'Image could not be removed.');}finally{setBusy(false);}};
  return <div className="menu-image-control">{imageId&&<img src={api.menuImageUrl(type,id,outletId)} alt={`${name} image`} loading="lazy" />}
    <label className="menu-image-upload">{busy?'Saving…':imageId?'Change image':'Add image'}<input type="file" accept="image/png,image/jpeg" disabled={busy} onChange={event=>{void choose(event.currentTarget.files?.[0]);event.currentTarget.value='';}} /></label>
    {imageId&&<button type="button" className="text-button danger-text" disabled={busy} onClick={()=>void remove()}><Trash2 size={14}/>Remove</button>}
    <small>{message||'PNG or JPEG · under 10 MB'}</small>
  </div>;
}
import { BillChargeMasters } from './BillChargeMasters';
import { CustomerPageMaster } from './CustomerPageMaster';
import { TableWorkbookActions } from './TableWorkbookActions';

type SettingsTab = 'business-day' | 'business' | 'outlets' | 'groups' | 'categories' | 'items' | 'units' | 'taxes' | 'bill-charges' | 'tables' | 'customer-page' | 'team' | 'stewards' | 'nc-departments' | 'day-end-email' | 'print-policies' | 'payment-methods';
const tabs: { id: SettingsTab; title: string; Icon: typeof Store }[] = [
  { id: 'outlets', title: 'Branches & outlets', Icon: Building2 },
  { id: 'tables', title: 'Tables', Icon: MapPin },
  { id: 'customer-page', title: 'Customer page', Icon: Images },
  { id: 'groups', title: 'Groups', Icon: LayoutGrid },
  { id: 'categories', title: 'Categories', Icon: ChefHat },
  { id: 'items', title: 'Items', Icon: UtensilsCrossed },
  { id: 'units', title: 'Units', Icon: Settings2 },
  { id: 'taxes', title: 'Taxes', Icon: FilePenLine },
  { id: 'bill-charges', title: 'Service charges', Icon: ReceiptText },
  { id: 'payment-methods', title: 'Payment methods', Icon: CreditCard },
  { id: 'stewards', title: 'Stewards', Icon: Users },
  { id: 'nc-departments', title: 'NC Departments', Icon: Building2 },
  { id: 'print-policies', title: 'Print Rules', Icon: Printer },
  { id: 'business-day', title: 'Business Day', Icon: Store },
  { id: 'day-end-email', title: 'Day-End Email', Icon: Mail },
  { id: 'team', title: 'Branch logins & permissions', Icon: Users },
  { id: 'business', title: 'Business', Icon: Store },
];
const outletTabs: SettingsTab[] = ['tables', 'customer-page', 'groups', 'categories', 'items', 'units', 'taxes', 'bill-charges', 'nc-departments'];
const roleDescriptions: Record<Role, string> = {
  OWNER: 'All permissions, all outlets, including owner account management.',
  MANAGER: 'Can run the selected outlets, including permitted settings and reports. Only the property owner manages branch logins.',
  CASHIER: 'Dashboard, orders, bills and printing in assigned outlets.',
  WAITER: 'Orders, table transfers and printing in assigned outlets.',
  KITCHEN: 'Kitchen ticket progression and printing in assigned outlets.',
  ACCOUNTANT: 'Dashboard, reports and printing in assigned outlets.',
};
export function SettingsPage({ onOutletChange }: { onOutletChange: (id: string) => void }) {
  const { outletId, can, session, refreshSession, navigate } = useWorkspace(); const format = useMoney(); const state = useLoad(api.settings, []); const [tab, setTab] = useState<SettingsTab>('outlets');
  const [edit, setEdit] = useState<{ kind: SetupKind; entity?: SetupEntity; categoryId?: string; groupId?: string } | null>(null); const [prices, setPrices] = useState(false); const [itemMaster, setItemMaster] = useState(false);
  const [itemCategory, setItemCategory] = useState('');
  const [itemSearch, setItemSearch] = useState('');
  const [tableSearch, setTableSearch] = useState('');
  const [tableSection, setTableSection] = useState('');
  const [groupId, setGroupId] = useState('');
  const [stewardBranchId, setStewardBranchId] = useState('');
  const data = state.data;
  const selectedOutlet = data?.outlets.find(outlet => outlet.id === outletId); const scoped = <T extends { outlet_id: string },>(values: T[] = []) => values.filter(v => v.outlet_id === outletId);
  const groups = scoped(data?.groups);
  const selectedGroup = groups.find(group => group.id === groupId) ?? groups[0];
  const categories = scoped(data?.categories);
  const groupCategories = categories.filter(category => selectedGroup && categoryGroupIds(category).includes(selectedGroup.id));
  const items = scoped(data?.items);
  const selectedCategory = categories.find(category => category.id === itemCategory) ?? categories[0];
  const open = (kind: SetupKind, entity?: SetupEntity, categoryId?: string, groupId?: string) => setEdit({ kind, entity, categoryId, groupId });
  const configureOutlet = (id: string) => { onOutletChange(id); setItemCategory(''); setGroupId(''); setTab('tables'); };
  const editButton = (kind: SetupKind, entity: SetupEntity) => <button className="text-button" onClick={() => open(kind, entity)}><FilePenLine size={15} />Edit</button>;
  const saved = async () => { state.reload(); await refreshSession(); };
  const setupSaved = async (id?: string) => {
    await saved();
    if (!edit?.entity && id && edit?.kind === 'outlets') configureOutlet(id);
    if (!edit?.entity && id && edit?.kind === 'groups') { setGroupId(id); setTab('categories'); }
    if (!edit?.entity && id && edit?.kind === 'categories') { setItemCategory(id); setTab('items'); }
  };
  if (!can('SETTINGS')) return <Empty title="Settings are restricted" text="Your login does not have permission to manage restaurant configuration." />;
  return <div className="page"><PageHeader title="Masters" description="Manage branches, outlets, tables, menus, and staff." actions={<Refresh onClick={state.reload} busy={state.loading} />} /><SectionPicker label="Master section" value={tab} choices={tabs.filter(t => (t.id !== 'team' || can('USERS')) && (!['business-day','day-end-email'].includes(t.id) || session.user.role === 'OWNER') && (t.id !== 'payment-methods' || session.user.role === 'OWNER')).map(t => ({ value: t.id, label: t.title, disabled: outletTabs.includes(t.id) && !outletId }))} onChange={value => setTab(value as SettingsTab)} /><div className="settings-tabs tabs">{tabs.filter(t => (t.id !== 'team' || can('USERS')) && (!['business-day','day-end-email'].includes(t.id) || session.user.role === 'OWNER') && (t.id !== 'payment-methods' || session.user.role === 'OWNER')).map(({ id, title, Icon }) => <button key={id} className={tab === id ? 'active' : ''} disabled={outletTabs.includes(id) && !outletId} onClick={() => setTab(id)}><Icon size={17} />{title}</button>)}</div>{state.error ? <LoadError error={state.error} retry={state.reload} /> : state.loading && !data ? <Loading /> : data && <>
    {outletTabs.includes(tab) && selectedOutlet && <section className="card masters-outlet">
      <Field label="Setup outlet"><select aria-label="Setup outlet" value={outletId}
        onChange={event => { onOutletChange(event.target.value); setItemCategory(''); setTableSection(''); setItemSearch(''); setTableSearch(''); }}>
        {data.outlets.map(outlet => <option key={outlet.id} value={outlet.id}>{outlet.name} · {data.branches.find(branch => branch.id === outlet.branch_id)?.name}</option>)}
      </select></Field>
      <p className="muted">{scoped(data.tables).length} tables · {categories.length} categories · {items.length} items</p>
    </section>}
    {tab === 'business' && <BusinessForm key={data.tenant.id} data={data} canManageRounding={session.user.role === 'OWNER'} onSaved={saved} />}
    {tab === 'payment-methods' && session.user.role === 'OWNER' && <PaymentMethodsPage branches={data.branches} methods={data.paymentMethods || []} onSaved={saved} />}
    {tab === 'business-day' && <DaySettings branches={data.branches}/>}
    {tab === 'day-end-email' && <DayEndEmailSettingsPage key={tab} branches={data.branches} outlets={data.outlets} activeBranchId={selectedOutlet?.branch_id || 'ALL'} settings={data.dayEndEmailSettings || []} deliveries={data.dayEndEmailDeliveries || []} emailConfigured={data.emailConfigured === true} onSaved={saved} />}
    {tab === 'print-policies' && <PrintPoliciesPage key={selectedOutlet?.branch_id || data.branches[0]?.id} branches={data.branches} outlets={data.outlets} initialBranchId={selectedOutlet?.branch_id} policies={data.branchPrintPolicies || []} onSaved={saved} />}
    {tab === 'customer-page' && selectedOutlet && <CustomerPageMaster key={outletId} outletId={outletId} outletName={selectedOutlet.name} />}
    {tab === 'outlets' && <div className="settings-two-columns"><section className="card"><div className="section-heading"><div><h2>Branches</h2><p>Business locations</p></div>{session.user.role === 'OWNER' && <Button className="secondary" onClick={() => open('branches')}><Plus size={16} />Add branch</Button>}</div>{data.branches.length ? <div className="entity-list">{data.branches.map(branch => <div key={branch.id}><span className="entity-icon"><Building2 size={22} /></span><div><h3>{branch.name}</h3><p>{branch.address || 'No address provided'}</p></div><Badge>{data.outlets.filter(o => o.branch_id === branch.id).length} outlets</Badge>{session.user.role === 'OWNER' && <div className="heading-actions">{editButton('branches', branch)}<StructureDelete kind="branches" id={branch.id} name={branch.name} onDeleted={saved} /></div>}</div>)}</div> : <Empty title="No branches yet" text="Add a branch, then configure its outlets." />}</section><section className="card"><div className="section-heading"><div><h2>Service outlets</h2><p>Only accessible outlets are shown</p></div>{session.user.role === 'OWNER' && <Button onClick={() => open('outlets')} disabled={!data.branches.length}><Plus size={16} />Add outlet</Button>}</div>{data.outlets.map(outlet => <div className="outlet-setting" key={outlet.id}><div className="section-heading"><div><h3>{outlet.name}{outlet.id === outletId && <Badge>Current</Badge>}</h3><p>{data.branches.find(b => b.id === outlet.branch_id)?.name}</p></div><div className="heading-actions"><Button className="secondary" onClick={() => configureOutlet(outlet.id)}>Set up outlet</Button>{editButton('outlets', outlet)}{session.user.role === 'OWNER' && <StructureDelete kind="outlets" id={outlet.id} name={outlet.name} onDeleted={saved} />}</div></div><div className="permission-list">{outlet.service_modes?.map(m => <Badge key={m}>{label(m)}</Badge>)}</div><p className="small-text muted">{(data.branches.find(b => b.id === outlet.branch_id)?.payment_methods || outlet.payment_methods || []).map(m => outlet.payment_method_labels?.[m] || data.paymentMethods?.find(pm => pm.code === m)?.name || label(m)).join(' · ')} · Branch-wide payment methods<br />{outlet.currency} · {outlet.timezone}</p></div>)}</section></div>}
    {tab === 'groups' && selectedOutlet && <section className="card">
      <div className="section-heading"><div><h2>Groups</h2><p>Groups for {selectedOutlet.name}</p></div>
        <Button onClick={() => open('groups')}><Plus size={16} />Add group</Button></div>
      {groups.length ? <div className="table-scroll"><table className="data-table compact-records">
        <thead><tr><th>Group</th><th>Categories</th><th>Actions</th></tr></thead>
        <tbody><PaginatedRows rows={groups} columns={3} renderRow={(group: MenuGroup) => <tr key={group.id}>
          <td data-label="Group">{group.name}</td><td data-label="Categories">{categories.filter(category => categoryGroupIds(category).includes(group.id)).length}</td>
          <td data-label="Actions"><div className="heading-actions">
            <Button className="secondary" onClick={() => { setGroupId(group.id); setTab('categories'); }}>View categories</Button>
            {editButton('groups', group)}<MasterDelete kind="groups" id={group.id} outletId={outletId} name={group.name} onDeleted={saved} />
          </div></td>
        </tr>} /></tbody>
      </table></div> : <Empty title="No groups yet" text="Add a group before creating categories." />}
    </section>}
    {tab === 'categories' && selectedOutlet && <section className="card">
      <div className="section-heading"><div><h2>Categories</h2><p>Menu categories for {selectedOutlet.name}</p></div>
        <Button onClick={() => open('categories', undefined, undefined, selectedGroup?.id)} disabled={!selectedGroup}><Plus size={16} />Add category</Button></div>
      {groups.length > 0 && <Field label="Category group"><select aria-label="Category group" value={selectedGroup?.id || ''}
        onChange={event => setGroupId(event.target.value)}>
        {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select></Field>}
      {groupCategories.length ? <div className="table-scroll"><table className="data-table compact-records">
        <thead><tr><th>Category</th><th>Image</th><th>Items</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody><PaginatedRows rows={groupCategories} columns={5} renderRow={category => <tr key={category.id}>
          <td data-label="Category"><strong>{category.name}</strong></td><td data-label="Image"><MenuImageControl type="CATEGORY" id={category.id} outletId={outletId} imageId={category.image_id} name={category.name} onSaved={saved} /></td>
          <td data-label="Items">{items.filter(item => itemCategoryIds(item).includes(category.id)).length}</td>
          <td data-label="Status"><Badge status={category.available ? 'AVAILABLE' : 'DISABLED'}>{category.available ? 'Available' : 'Unavailable'}</Badge></td>
          <td data-label="Actions"><div className="heading-actions">
            <Button className="secondary" onClick={() => { setItemCategory(category.id); setTab('items'); }}>View items</Button>
            {editButton('categories', category)}<MasterDelete kind="categories" id={category.id} outletId={outletId} name={category.name} onDeleted={saved} />
          </div></td>
        </tr>} /></tbody>
      </table></div> : <Empty title="No categories yet" text="Create your first category before adding menu items." />}
    </section>}
    {tab === 'items' && selectedOutlet && <section className="card">
      <div className="section-heading"><div><h2>Items</h2><p>Menu for {selectedOutlet.name}</p></div>
        <div className="heading-actions">
          <Button className="secondary" onClick={() => setItemMaster(true)} disabled={!items.length}>Outlet rate & status</Button>
          <Button className="secondary" onClick={() => setPrices(true)} disabled={!items.length}>Bulk price adjustment</Button>
          <Button onClick={() => open('items', undefined, selectedCategory?.id)} disabled={!selectedCategory}><Plus size={16} />Add item</Button>
        </div>
      </div>
      <ItemWorkbookActions key={outletId} outletId={outletId} items={items} categories={categories} groups={groups}
        units={scoped(data.units)} taxes={scoped(data.taxes)} onSaved={saved} />
      {selectedCategory ? <>
        <div className="field"><span>Item category</span><SearchableChoice label="Item category" value={selectedCategory.id} choices={categories.map(category => ({ value: category.id, label: category.name + ' · ' + groups.filter(g => categoryGroupIds(category).includes(g.id)).map(g => g.name).join(', ') }))} required onChange={id => { setItemCategory(id); setItemSearch(''); }} /></div>
        <div className="review-filter-bar"><div className="search-box"><input aria-label="Search menu items" placeholder="Search items in this category…" value={itemSearch} onChange={event => setItemSearch(event.target.value)} /></div></div>
        {items.some(item => itemCategoryIds(item).includes(selectedCategory.id) && item.name.toLowerCase().includes(itemSearch.trim().toLowerCase())) ? <div className="table-scroll"><table className="data-table compact-records">
          <thead><tr><th>Item</th><th>Image</th><th>Price / tax</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody><PaginatedRows rows={items.filter(item => itemCategoryIds(item).includes(selectedCategory.id) && item.name.toLowerCase().includes(itemSearch.trim().toLowerCase()))} columns={5} renderRow={item => <tr key={item.id}>
            <td data-label="Item"><strong>{item.name}</strong>
              <small>{item.variants?.length || 0} variants · {item.modifiers?.length || 0} extras</small></td>
            <td data-label="Image"><MenuImageControl type="ITEM" id={item.id} outletId={outletId} imageId={item.image_id} name={item.name} onSaved={saved} /></td>
            <td data-label="Price / tax">{format(item.price)}<small>{number(item.tax_rate)}% tax</small></td>
            <td data-label="Status"><Badge status={item.available ? 'AVAILABLE' : 'DISABLED'}>{item.available ? 'Available' : 'Hidden'}</Badge></td>
            <td data-label="Actions"><div className="heading-actions">{editButton('items', item)}<MasterDelete kind="items" id={item.id} outletId={outletId} name={item.name} onDeleted={saved} /></div></td>
          </tr>} /></tbody>
        </table></div> : <Empty title={itemSearch ? "No matching items" : "No items in this category"} text={itemSearch ? "Try another search or category." : "Add an item to the outlet menu."} />}
      </> : <Empty title="Create a category first" text="Items belong to a category in the selected outlet."
        action={<Button onClick={() => setTab('categories')}>Go to categories</Button>} />}
    </section>}
    {(tab === 'units' || tab === 'taxes') && selectedOutlet && <MenuMasterPage key={outletId + tab}
      kind={tab} outletId={outletId} units={scoped(data.units)} taxes={scoped(data.taxes)} onSaved={saved} />}
    {tab === 'bill-charges' && selectedOutlet && <BillChargeMasters key={outletId} outletId={outletId} outletName={selectedOutlet.name} />}
    {tab === 'tables' && selectedOutlet && <section className="card"><div className="section-heading"><div><h2>Tables</h2><p>Tables for {selectedOutlet.name}. Use Excel row order to arrange sections and tables.</p></div><div className="heading-actions"><TableWorkbookActions outletId={outletId} onSaved={saved} />{can('ORDER') && <Button className="secondary" onClick={() => navigate({ page: 'floor' })}>View tables</Button>}<Button onClick={() => open('tables')}><Plus size={16} />Add table</Button></div></div><div className="review-filter-bar"><div className="search-box"><input aria-label="Search table master" placeholder="Search tables…" value={tableSearch} onChange={event => setTableSearch(event.target.value)} /></div><label className="field"><span>Section</span><select value={tableSection} onChange={event => setTableSection(event.target.value)}><option value="">All sections</option>{[...new Set(scoped(data.tables).map(table => table.section || 'Tables'))].map(section => <option key={section}>{section}</option>)}</select></label></div>{scoped(data.tables).filter(table => (!tableSection || (table.section || 'Tables') === tableSection) && (table.name + ' ' + (table.section || '')).toLowerCase().includes(tableSearch.trim().toLowerCase())).length ? <div className="table-scroll"><table className="data-table compact-records"><thead><tr><th>Table name</th><th>Section</th><th>Seats</th><th /></tr></thead><tbody><PaginatedRows rows={scoped(data.tables).filter(table => (!tableSection || (table.section || 'Tables') === tableSection) && (table.name + ' ' + (table.section || '')).toLowerCase().includes(tableSearch.trim().toLowerCase()))} columns={4} renderRow={t => <tr key={t.id}><td data-label="Table name"><strong>{t.name}</strong></td><td data-label="Section">{t.section || 'Tables'}</td><td data-label="Seats">{t.seats}</td><td data-label="Actions"><div className="heading-actions">{editButton('tables', t)}<MasterDelete kind="tables" id={t.id} outletId={outletId} name={t.name} onDeleted={saved} /></div></td></tr>} /></tbody></table></div> : <Empty title={tableSearch || tableSection ? 'No matching tables' : 'Give every guest a place'} text={tableSearch || tableSection ? 'Change the search or section filter.' : 'Create tables for the selected outlet.'} />}</section>}
    {tab === 'team' && <section className="card"><div className="section-heading"><div><h2>Branch logins</h2><p>Each login has a role, one branch and explicitly assigned outlets.</p></div>{session.user.role === 'OWNER' && <Button onClick={() => open('users')}><Plus size={16} />Create branch login</Button>}</div><div className="notice info"><ShieldCheck size={20} /><span>New accounts receive an initial password that you share securely. No invitation email is sent. Editing access can revoke active sessions.</span></div>{data.users.length ? <div className="table-scroll mobile-card-table"><table className="data-table"><thead><tr><th>Team member</th><th>Role</th><th>Outlet access</th><th>Allowed actions</th><th>Discount limit</th><th>Status</th><th>Actions</th></tr></thead><tbody><PaginatedRows rows={data.users} columns={7} renderRow={u => <tr key={u.id}><td data-label="Team member"><strong>{u.name}</strong><small>{u.email}</small></td><td data-label="Role"><Badge>{label(u.role)}</Badge></td><td data-label="Outlet access">{u.role === 'OWNER' ? 'All outlets' : (u.outlet_ids || []).map(id => data.outlets.find(o => o.id === id)?.name || 'Assigned outlet').join(', ') || 'No outlets assigned'}</td><td data-label="Allowed actions"><details className="permission-summary"><summary>{(u.permitted_actions ?? data.rolePermissions[u.role]).filter(permission => permission !== 'PRINT').length} permissions</summary><p>{(u.permitted_actions ?? data.rolePermissions[u.role]).filter(permission => permission !== 'PRINT').map(permissionName).join(', ')}</p></details></td><td data-label="Discount limit">{u.role === 'OWNER' ? 'No limit' : discountLimitText(u)}</td><td data-label="Status"><Badge status={u.active === false ? 'DISABLED' : 'AVAILABLE'}>{u.active === false ? 'Inactive' : 'Active'}</Badge></td><td data-label="Actions">{session.user.role === 'OWNER' ? editButton('users', u) : <span className="small-text muted">Owner only</span>}</td></tr>} /></tbody></table></div> : <Empty title="No team accounts available" text="Create a team member or verify your user-management permission." />}<div className="role-guide"><h3>Clear responsibilities</h3>{Object.entries(roleDescriptions).map(([role, description]) => <div key={role}><strong>{label(role)}</strong><p>{description}</p></div>)}</div></section>}
    {tab === 'stewards' && <section className="card">
      <div className="section-heading"><div><h2>Branch stewards</h2><p>Manage one steward list shared by every outlet in the branch.</p></div></div>
      <Field label="Branch"><select value={stewardBranchId || selectedOutlet?.branch_id || ''} onChange={event => setStewardBranchId(event.target.value)}>
        {data.branches.filter(branch => data.outlets.some(outlet => outlet.branch_id === branch.id)).map(branch => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
      </select></Field>
      {(stewardBranchId || selectedOutlet?.branch_id) && <BranchStewards key={stewardBranchId || selectedOutlet?.branch_id} branchId={stewardBranchId || selectedOutlet?.branch_id || ''}
        branchName={data.branches.find(branch => branch.id === (stewardBranchId || selectedOutlet?.branch_id))?.name || 'Selected branch'}
        entries={data.stewards.filter(steward => steward.branch_id === (stewardBranchId || selectedOutlet?.branch_id))} onSaved={saved} />}
    </section>}
    {tab === 'nc-departments' && selectedOutlet && <NamedOutletMaster key={outletId + tab}
      kind="nc-departments" outletId={outletId} entries={scoped(data.ncDepartments)} onSaved={saved} />}
    {prices && <OutletPriceDialog key={outletId} outletId={outletId} categories={scoped(data.categories)} items={scoped(data.items)} onClose={() => setPrices(false)} onSaved={saved} />}
    {itemMaster && <OutletItemMasterDialog key={outletId} outletId={outletId} categories={categories} items={items} onClose={() => setItemMaster(false)} onSaved={saved} />}
    {edit && <SetupDialog key={`${edit.kind}-${edit.entity?.id || 'new'}`} kind={edit.kind} entity={edit.entity} categoryId={edit.categoryId} groupId={edit.groupId} data={data} onClose={() => setEdit(null)} onSaved={setupSaved} />}
  </>}</div>;
}
function BranchStewards({ branchId, branchName, entries, onSaved }: {
  branchId: string; branchName: string; entries: Steward[]; onSaved: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<Steward | 'new' | null>(null);
  const [name, setName] = useState('');
  const [active, setActive] = useState(true);
  const action = useAction();
  const open = (steward: Steward | 'new') => {
    action.clear(); setEditing(steward); setName(steward === 'new' ? '' : steward.name); setActive(steward === 'new' || steward.active);
  };
  return <>
    <div className="section-heading"><div><h3>{branchName} stewards</h3><p>These stewards can be assigned to tables in any outlet in this branch.</p></div><Button onClick={() => open('new')}><Plus size={16} />Add steward</Button></div>
    {entries.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Name</th><th>Status</th><th>Actions</th></tr></thead><tbody>
      <PaginatedRows rows={entries} columns={3} renderRow={steward => <tr key={steward.id}><td>{steward.name}</td><td><Badge status={steward.active ? 'AVAILABLE' : 'DISABLED'}>{steward.active ? 'Active' : 'Inactive'}</Badge></td>
        <td><div className="heading-actions"><button className="text-button" onClick={() => open(steward)}>Edit</button><MasterDelete kind="stewards" id={steward.id} branchId={branchId} name={steward.name} onDeleted={onSaved} /></div></td></tr>} />
    </tbody></table></div> : <p className="muted">Add a steward once here; they will be available across the branch’s outlets.</p>}
    {editing && <Modal title={(editing === 'new' ? 'Add' : 'Edit') + ' branch steward'} onClose={() => setEditing(null)} noClose={action.busy}>
      <form onSubmit={event => { event.preventDefault(); void action.run(async () => {
        await api.saveNamedMaster('stewards', { branchId, name: name.trim(), active }, editing === 'new' ? undefined : editing.id);
        await onSaved(); setEditing(null);
      }); }}>
        <fieldset disabled={action.busy}><Field label="Steward name"><input name="name" value={name} onChange={event => setName(event.target.value)} maxLength={120} required /></Field><CheckField label="Active" checked={active} onChange={setActive} /></fieldset>
        {action.feedback}<div className="modal-actions"><Button type="submit" busy={action.busy} disabled={!name.trim()}>Save steward</Button></div>
      </form>
    </Modal>}
  </>;
}

function NamedOutletMaster({ kind, outletId, entries, onSaved }: {
  kind: 'nc-departments'; outletId: string; entries: OutletNamedMaster[]; onSaved: () => Promise<void>;
}) {
  const singular = 'NC department';
  const [editing, setEditing] = useState<OutletNamedMaster | 'new' | null>(null);
  const [name, setName] = useState('');
  const [active, setActive] = useState(true);
  const action = useAction();
  const open = (steward: OutletNamedMaster | 'new') => {
    action.clear();
    setEditing(steward);
    setName(steward === 'new' ? '' : steward.name);
    setActive(steward === 'new' || steward.active);
  };
  return <section className="card">
    <div className="section-heading"><h2>NC Departments</h2><Button onClick={() => open('new')}><Plus size={16} />Add {singular}</Button></div>
    {entries.length ? <div className="table-scroll"><table className="data-table">
      <thead><tr><th>Name</th><th>Status</th><th>Actions</th></tr></thead>
      <tbody><PaginatedRows rows={entries} columns={3} renderRow={steward => <tr key={steward.id}><td>{steward.name}</td>
        <td><Badge status={steward.active ? 'AVAILABLE' : 'DISABLED'}>{steward.active ? 'Active' : 'Inactive'}</Badge></td>
        <td><div className="heading-actions"><button className="text-button" onClick={() => open(steward)}>Edit</button><MasterDelete kind={kind} id={steward.id} outletId={outletId} name={steward.name} onDeleted={onSaved} /></div></td></tr>} /></tbody>
    </table></div> : <p className="muted">Add a department to select it when sending an NC KOT.</p>}
    {editing && <Modal title={(editing === 'new' ? 'Add ' : 'Edit ') + singular} onClose={() => setEditing(null)} noClose={action.busy}>
      <form onSubmit={event => {
        event.preventDefault();
        void action.run(async () => {
          await api.saveNamedMaster(kind, { outletId, name: name.trim(), active }, editing === 'new' ? undefined : editing.id);
          await onSaved();
          setEditing(null);
        });
      }}>
        <fieldset disabled={action.busy}>
          <Field label="Department name"><input name="name" value={name} onChange={event => setName(event.target.value)} maxLength={120} required /></Field>
          <CheckField label="Active" checked={active} onChange={setActive} />
        </fieldset>
        {action.feedback}
        <div className="modal-actions"><Button type="submit" busy={action.busy} disabled={!name.trim()}>Save {singular}</Button></div>
      </form>
    </Modal>}
  </section>;
}
function PaymentMethodsPage({ branches, methods, onSaved }: { branches: Branch[]; methods: PaymentMethodMaster[]; onSaved: () => Promise<void> }) {
  const builtIns = [{ code: 'CASH', name: 'Cash', built_in: true }, { code: 'CARD', name: 'Card', built_in: true }, { code: 'UPI', name: 'UPI', built_in: true }];
  const allMethods = [...builtIns, ...methods.filter(method => !method.built_in)];
  const [branchId, setBranchId] = useState(branches[0]?.id || '');
  const branch = branches.find(row => row.id === branchId);
  const [selected, setSelected] = useState<string[]>(branch?.payment_methods || ['CASH', 'CARD', 'UPI']);
  const [name, setName] = useState('');
  const add = useAction(); const save = useAction();
  const addMethod = async (event: React.FormEvent) => {
    event.preventDefault();
    await add.run(async () => { await api.addPaymentMethod(name.trim()); setName(''); await onSaved(); }, 'Payment method added. Choose which branches accept it.');
  };
  const saveBranch = async (event: React.FormEvent) => {
    event.preventDefault();
    await save.run(async () => { await api.saveBranchPaymentMethods(branchId, selected); await onSaved(); }, 'Branch payment methods saved.');
  };
  return <div className="settings-two-columns">
    <section className="card"><div className="section-heading"><div><h2>Payment method options</h2><p>Add the methods your restaurant may accept. Cash, Card and UPI are built in.</p></div><CreditCard size={22} className="muted" /></div>
      <div className="permission-list">{allMethods.map(method => <Badge key={method.code}>{method.name}{method.built_in ? ' · Built in' : ''}</Badge>)}</div>
      <form onSubmit={addMethod}><Field label="New payment method" hint="For example: Google Pay, NEFT, or Gift Card"><input required maxLength={60} value={name} onChange={event => setName(event.target.value)} placeholder="Enter method name" /></Field>{add.feedback}<Button busy={add.busy} disabled={add.blocked}><Plus size={16} />Add payment method</Button></form>
    </section>
    <section className="card"><div className="section-heading"><div><h2>Accepted by branch</h2><p>Every outlet in this branch uses the same accepted methods.</p></div><Building2 size={22} className="muted" /></div>
      {!branches.length ? <Empty title="No branches yet" text="Add a branch before choosing its payment methods." /> : <form onSubmit={saveBranch}>
        <Field label="Branch"><select value={branchId} onChange={event => { const nextId = event.target.value; setBranchId(nextId); setSelected(branches.find(row => row.id === nextId)?.payment_methods || ['CASH', 'CARD', 'UPI']); }}>
          {branches.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
        </select></Field>
        <div className="outlet-checkboxes">{allMethods.map(method => <CheckField key={method.code} label={method.name} checked={selected.includes(method.code)} onChange={checked => setSelected(current => checked ? [...current, method.code] : current.filter(code => code !== method.code))} />)}</div>
        {save.feedback}<p className="small-text muted">Finish active orders in this branch before changing accepted methods. Custom methods are recorded as manually confirmed payments; Cash tender/change and Card confirmation rules remain in place.</p>
        <Button busy={save.busy} disabled={save.blocked || !selected.length}><Save size={16} />Save branch methods</Button>
      </form>}
    </section>
  </div>;
}

function BusinessForm({ data, canManageRounding, onSaved }: { data: Settings; canManageRounding: boolean; onSaved: () => Promise<void> }) {
  const t = data.tenant; const [form, setForm] = useState({ name: t.name, receiptAddress: t.receipt_address || '', taxNumber: t.tax_number || '', phone: t.phone || '', receiptFooter: t.receipt_footer || '', roundOffEnabled: t.round_off_enabled === true }); const action = useAction();
  const field = (key: 'name' | 'receiptAddress' | 'taxNumber' | 'phone' | 'receiptFooter', value: string) => setForm(f => ({ ...f, [key]: value }));
  return <div className="business-grid"><section className="card"><div className="section-heading"><div><h2>Your restaurant identity</h2><p>These details appear on guest receipts.</p></div><Store size={22} className="muted" /></div><form onSubmit={e => { e.preventDefault(); void action.run(async () => { await api.business(form); await onSaved(); }, 'Business details saved.'); }}><fieldset disabled={action.blocked}><Field label="Business name"><input required value={form.name} onChange={e => field('name', e.target.value)} /></Field><Field label="Receipt address"><textarea value={form.receiptAddress} onChange={e => field('receiptAddress', e.target.value)} /></Field><div className="form-grid"><Field label="Tax registration number"><input value={form.taxNumber} onChange={e => field('taxNumber', e.target.value)} /></Field><Field label="Business phone"><input type="tel" value={form.phone} onChange={e => field('phone', e.target.value)} /></Field></div><Field label="Receipt footer"><textarea value={form.receiptFooter} onChange={e => field('receiptFooter', e.target.value)} placeholder="Thank you for dining with us." /></Field><div className="bill-options-panel"><h3>Bill totals</h3><CheckField label="Round bills to the nearest rupee" checked={form.roundOffEnabled} disabled={!canManageRounding} onChange={roundOffEnabled => setForm(current => ({ ...current, roundOffEnabled }))} /><p className="small-text muted">When enabled, each bill is rounded to the nearest ₹1 (50 paise rounds up). The signed adjustment prints on the bill and appears in the Round-off report. This setting applies to every outlet; existing bills keep their saved calculation.</p></div></fieldset>{action.feedback}<Button busy={action.busy} disabled={action.blocked}><Save size={17} />Save business details</Button></form></section><aside className="settings-aside"><span className="eyebrow">IT’S IN THE DETAILS</span><div className="mini-receipt"><Store size={28} /><h3>{form.name || 'Your restaurant'}</h3><p className="pre-line">{form.receiptAddress || 'Your receipt address'}</p>{form.taxNumber && <p>Tax ID: {form.taxNumber}</p>}<div className="receipt-rule" /><span>Receipt identity preview</span><div className="receipt-rule" /><p>{form.receiptFooter || 'Thank you for dining with us.'}</p></div><p className="small-text muted">This is a layout preview, not a financial receipt. Changes apply after saving.</p><div className="workspace-slug"><ShieldCheck size={18} /><div><strong>{t.slug}</strong><small>Your immutable workspace identifier</small></div></div></aside></div>;
}

type FormValues = Record<string, string | boolean>;
function initialValues(kind: SetupKind, entity?: SetupEntity): FormValues {
  const common: FormValues = { name: entity?.name || '' };
  if (kind === 'branches') return { ...common, address: (entity as Branch | undefined)?.address || '' };
  if (kind === 'outlets') { const e = entity as Outlet | undefined; return { ...common, branchId: e?.branch_id || '', serviceModes: e?.service_modes?.join(', ') || 'DINE_IN, TAKEAWAY, DELIVERY', currency: e?.currency || 'INR', timezone: e?.timezone || 'Asia/Kolkata' }; }
  if (kind === 'categories') { const e = entity as Category | undefined; return { ...common, department: e?.department || 'Kitchen', groupId: e?.group_id || '', sortOrder: String(e?.sort_order ?? 0), available: e?.available ?? true }; }
  if (kind === 'items') { const e = entity as MenuItem | undefined; return { ...common, categoryId: e?.category_id || '', unitId: e?.unit_id || '', taxId: e?.tax_id || '', description: e?.description || '', price: String(e?.price ?? ''), taxRate: String(e?.tax_rate ?? 0), available: e?.available ?? true }; }
  if (kind === 'tables') { const e = entity as RestaurantTable | undefined; return { ...common, section: e?.section || 'Tables', seats: String(e?.seats ?? 2) }; }
  if (kind === 'users') { const e = entity as User | undefined; return { ...common, email: e?.email || '', password: '', role: e?.role || 'WAITER', active: e?.active ?? true, discountLimitType: e?.discount_limit_type || 'PERCENT', discountLimitValue: String(e?.discount_limit_value ?? e?.discount_limit_percent ?? 0) }; }
  const e = entity as PrinterEntity | undefined; return { ...common, deviceKey: e?.device_key || '', documentType: e?.document_type || 'KOT', paperWidth: String(e?.paper_width ?? 80), copies: String(e?.copies ?? 1), enabled: e?.enabled ?? true, isFallback: e?.is_fallback ?? false, isReceipt: e?.is_receipt ?? false, template: e?.template || 'STANDARD' };
}
function SetupDialog({ kind, entity, categoryId, groupId, data, onClose, onSaved }: { kind: SetupKind; entity?: SetupEntity; categoryId?: string; groupId?: string; data: Settings; onClose: () => void; onSaved: (id?: string) => Promise<void> }) {
  const { outletId } = useWorkspace(); const [form, setForm] = useState<FormValues>(() => ({ ...initialValues(kind, entity), ...(!entity ? { ...(categoryId ? { categoryId } : {}), ...(groupId ? { groupId } : {}) } : {}) })); const [access, setAccess] = useState<string[]>(kind === 'users' && entity ? (entity as User).outlet_ids || [] : outletId ? [outletId] : []); const [variants, setVariants] = useState<PriceOption[]>(kind === 'items' && entity ? (entity as MenuItem).variants || [] : []); const [extraCategories, setExtraCategories] = useState<string[]>(kind === 'items' && entity ? itemCategoryIds(entity as MenuItem) : []); const [modifiers, setModifiers] = useState<PriceOption[]>(kind === 'items' && entity ? (entity as MenuItem).modifiers || [] : []); const action = useAction(onClose);
  const [extraGroups, setExtraGroups] = useState<string[]>(kind === 'categories' && entity ? categoryGroupIds(entity as Category) : []);
  const str = (key: string) => String(form[key] ?? ''); const bool = (key: string) => form[key] === true; const set = (key: string, value: string | boolean) => setForm(f => ({ ...f, [key]: value }));
  const configuredUser = kind === 'users' ? entity as User | undefined : undefined;
  const [branchId, setBranchId] = useState(() => {
    const assignments = configuredUser?.outlet_ids ?? (outletId ? [outletId] : []);
    const branches = new Set(data.outlets.filter(row => assignments.includes(row.id)).map(row => row.branch_id));
    return branches.size === 1 ? [...branches][0] : '';
  });
  const [permissions, setPermissions] = useState<Permission[] | null>(configuredUser?.permitted_actions ?? null);
  const role = str('role') as Role;
  const rolePermissions = (data.rolePermissions[role] || []).filter(permission => permission !== 'PRINT');
  const permissionCatalog = (data.permissionCatalog || []).filter(permission => permission !== 'PRINT');
  const canDiscount = role !== 'OWNER' && permissionCatalog.includes('DISCOUNT') && (permissions ?? rolePermissions).includes('DISCOUNT');
  const assignedOutlets = data.outlets.filter(row => row.branch_id === branchId);
  const tax = data.taxes.find(entry => entry.outlet_id === outletId && entry.id === str('taxId'));
  const csv = (key: string) => [...new Set(str(key).split(',').map(s => s.trim().toUpperCase()).filter(Boolean))];
  const text = (key: string, title: string, options: { type?: string; required?: boolean; hint?: string; placeholder?: string; min?: number; max?: number; step?: string; minLength?: number; pattern?: string } = {}) => <Field label={title} hint={options.hint}><input value={str(key)} onChange={e => set(key, e.target.value)} type={options.type || 'text'} required={options.required ?? true} placeholder={options.placeholder} min={options.min} max={options.max} step={options.step} minLength={options.minLength} pattern={options.pattern} autoComplete={options.type === 'password' ? 'new-password' : undefined} /></Field>;
  const select = (key: string, title: string, options: { id: string; name: string }[]) => <Field label={title}><select required value={str(key)} onChange={e => set(key, e.target.value)}><option value="">Select {title.toLowerCase()}</option>{options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>;
  const toggle = (key: string, title: string) => <CheckField label={title} checked={bool(key)} onChange={v => set(key, v)} />;
  const save = async () => {
    const name = str('name').trim(); if (!name) throw new Error('A name is required.');
    let savedId: string | undefined;
    switch (kind) {
      case 'branches': await api.saveSetup('branches', { name, address: str('address') }, entity?.id); break;
      case 'outlets': {
        if (!csv('serviceModes').length) throw new Error('At least one service mode is required.');
        try { new Intl.DateTimeFormat('en', { timeZone: str('timezone') }); } catch { throw new Error('Enter a valid IANA timezone, such as Asia/Kolkata.'); }
        savedId = (await api.saveSetup('outlets', { name, branchId: str('branchId'), serviceModes: csv('serviceModes'), currency: str('currency').toUpperCase(), timezone: str('timezone') }, entity?.id)).id; break;
      }
      case 'groups':
        savedId = (await api.saveSetup('groups', { name, outletId }, entity?.id)).id; break;
      case 'categories': savedId = (await api.saveSetup('categories', { name, outletId, groupId: str('groupId'), groupIds: [...new Set([str('groupId'), ...extraGroups])], department: str('department'), sortOrder: Number(str('sortOrder')), available: bool('available') }, entity?.id)).id; break;
      case 'items': {
        for (const [title, options] of [['Variants', variants], ['Modifiers', modifiers]] as const) { if (options.some(o => !o.name.trim() || !Number.isFinite(number(o.price)) || number(o.price) < 0)) throw new Error(`${title} require a name and non-negative price.`); if (new Set(options.map(o => o.name.trim().toLowerCase())).size !== options.length) throw new Error(`${title} names must be unique.`); }
        await api.saveSetup('items', { name, outletId, categoryId: str('categoryId'), categoryIds: [...new Set([str('categoryId'), ...extraCategories])], description: str('description'), price: Number(str('price')), taxRate: str('taxId') ? 0 : Number(str('taxRate')), unitId: str('unitId') || null, taxId: str('taxId') || null, available: bool('available'), variants: variants.map(v => ({ name: v.name.trim(), price: number(v.price) })), modifiers: modifiers.map(v => ({ name: v.name.trim(), price: number(v.price) })) }, entity?.id); break;
      }
      case 'tables': await api.saveSetup('tables', { name, outletId, section: str('section'), seats: Number(str('seats')) }, entity?.id); break;
      case 'users':
        if (role !== 'OWNER' && (!branchId || !access.length || access.some(id => !assignedOutlets.some(outlet => outlet.id === id)))) {
          throw new Error('Choose a branch and at least one outlet in that branch.');
        }
        if (permissions?.length === 0) throw new Error('Choose at least one allowed action for this login.');
        await api.saveSetup('users', { name, email: str('email'), role, outletIds: role === 'OWNER' ? (configuredUser?.outlet_ids || []) : access,
          discountLimitType: canDiscount ? str('discountLimitType') as 'PERCENT' | 'AMOUNT' : 'PERCENT',
          discountLimitValue: canDiscount ? Number(str('discountLimitValue')) : 0,
          ...(permissions && role !== 'OWNER' ? { permissions } : {}),
          ...(entity ? { active: bool('active') } : { password: str('password') }) }, entity?.id);
        break;
      case 'printers': await api.saveSetup('printers', { name, outletId, deviceKey: str('deviceKey'), documentType: str('documentType'), paperWidth: Number(str('paperWidth')), copies: Number(str('copies')), enabled: bool('enabled'), isFallback: bool('isFallback'), isReceipt: bool('isReceipt'), template: str('template') }, entity?.id); break;
    }
    await onSaved(savedId); onClose();
  };
  const singular: Record<SetupKind, string> = { branches: 'branch', outlets: 'outlet', groups: 'group', categories: 'category', items: 'menu item', tables: 'table', users: 'branch login', printers: 'printer' };
  return <Modal title={`${entity ? 'Edit' : 'Add'} ${singular[kind]}`} subtitle={['groups', 'categories', 'items', 'tables', 'printers'].includes(kind) ? 'Saved in the currently selected outlet. Relationships are verified by the server.' : 'Set up the details your restaurant runs on.'} onClose={onClose} wide={['items', 'users', 'printers', 'outlets'].includes(kind)} noClose={action.busy}><form onSubmit={e => { e.preventDefault(); void action.run(save); }}><fieldset disabled={action.blocked}>{text('name', kind === 'users' ? 'Full name' : 'Name')}
    {kind === 'branches' && <Field label="Address"><textarea value={str('address')} onChange={e => set('address', e.target.value)} /></Field>}
    {kind === 'outlets' && <>{select('branchId', 'Branch', data.branches)}<div className="form-grid">{text('serviceModes', 'Enabled service modes', { hint: 'Comma-separated: DINE_IN, TAKEAWAY, DELIVERY, ROOM_SERVICE' })}{text('currency', 'Currency code', { pattern: '[A-Za-z]{3}', hint: 'ISO currency code, for example INR' })}{text('timezone', 'Outlet timezone', { hint: 'IANA timezone, for example Asia/Kolkata' })}</div><p className="small-text muted">Payment methods are configured centrally for the selected branch in Masters → Payment methods.</p></>}
    {kind === 'categories' && <><div className="form-grid">{select('groupId', 'Primary group', data.groups.filter(group => group.outlet_id === outletId))}{text('sortOrder', 'Display position', { type: 'number', min: 0, step: '1' })}</div><div className="form-grid"><strong>Also show in groups</strong>{data.groups.filter(group => group.outlet_id === outletId && group.id !== str('groupId')).map(group => <CheckField key={group.id} label={group.name} checked={extraGroups.includes(group.id)} onChange={checked => setExtraGroups(previous => checked ? [...previous, group.id] : previous.filter(id => id !== group.id))} />)}</div>{toggle('available', 'Available for ordering')}<p className="small-text muted">Turning this off hides the category and its items from ordering for this outlet.</p></>}
    {kind === 'items' && <>{select('categoryId', 'Primary category', data.categories.filter(c => c.outlet_id === outletId))}<div className="form-grid"><strong>Also show in categories</strong>{data.categories.filter(c => c.outlet_id === outletId && c.id !== str('categoryId')).map(c => <CheckField key={c.id} label={c.name} checked={extraCategories.includes(c.id)} onChange={checked => setExtraCategories(previous => checked ? [...previous, c.id] : previous.filter(id => id !== c.id))} />)}</div><Field label="Description"><textarea value={str('description')} onChange={e => set('description', e.target.value)} /></Field><div className="form-grid">{text('price', 'Base price', { type: 'number', min: 0, step: '0.01' })}<Field label="Unit"><select aria-label="Unit" value={str('unitId')} onChange={event => set('unitId', event.target.value)}>
      <option value="">No unit</option>{data.units.filter(unit => unit.outlet_id === outletId).map(unit => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
    </select></Field>
    <Field label="Tax master"><select aria-label="Tax master" value={str('taxId')} onChange={event => set('taxId', event.target.value)}>
      <option value="">Enter a custom rate</option>{data.taxes.filter(entry => entry.outlet_id === outletId).map(entry => <option key={entry.id} value={entry.id}>{entry.name} ({entry.rate}%)</option>)}
    </select></Field>
    {tax ? <Field label="Tax rate (%)"><input readOnly value={tax.rate} /></Field>
      : text('taxRate', 'Tax rate (%)', { type: 'number', min: 0, max: 100, step: '0.01' })}</div><div className="form-grid">{toggle('available', 'Available for ordering')}</div><PriceOptions title="Variants" hint="Absolute prices that replace the base price, e.g. Regular / Large." value={variants} onChange={setVariants} /><PriceOptions title="Modifiers" hint="Additive prices for extras, e.g. Extra cheese." value={modifiers} onChange={setModifiers} /></>}
    {kind === 'tables' && <div className="form-grid">{text('section', 'Section', { placeholder: 'e.g. Dining, VIP, Bar' })}{text('seats', 'Seats', { type: 'number', min: 1, max: 100, step: '1' })}</div>}
    {kind === 'users' && <>{text('email', 'Email address', { type: 'email' })}{!entity && text('password', 'Initial password', { type: 'password', minLength: 8, hint: 'At least 8 characters. Share securely; no invitation email is sent.' })}<Field label="Role"><select aria-label="Role" value={role} onChange={event => { set('role', event.target.value); setPermissions(null); }}>
      {(Object.keys(roleDescriptions) as Role[]).filter(value => value !== 'OWNER' || configuredUser?.role === 'OWNER').map(value =>
        <option key={value} value={value}>{label(value)}</option>)}
    </select></Field>
    <p className="notice info">{roleDescriptions[role]}</p>
    {role !== 'OWNER' && <>
      <Field label="Branch"><select aria-label="Branch" required value={branchId} onChange={event => { setBranchId(event.target.value); setAccess([]); }}>
        <option value="">Select a branch</option>{data.branches.map(branch => <option value={branch.id} key={branch.id}>{branch.name}</option>)}
      </select></Field>
      <h3>Assigned outlets</h3>
      {branchId && !assignedOutlets.length && <p className="small-text muted">This branch has no outlets yet. Create an outlet for it first.</p>}
      <div className="outlet-checkboxes">{assignedOutlets.map(outlet => <CheckField key={outlet.id} label={outlet.name}
        checked={access.includes(outlet.id)} onChange={checked => setAccess(ids => checked ? [...ids, outlet.id] : ids.filter(id => id !== outlet.id))} />)}</div>
      <h3>What this user can do</h3>
      <CheckField label="Customize this login’s permissions" checked={permissions !== null}
        onChange={checked => setPermissions(checked ? [...rolePermissions] : null)} />
      <p className="small-text muted">Choose any supported permission for this login. The role is a label; these selections control access.</p>
      {[
        {title:'Inventory areas',keys:['INVENTORY','BAR_VIEW','BAR_COUNTER']},
        {title:'Kitchen and Main Bar actions',keys:['INVENTORY_MANAGE','INVENTORY_UPLOAD','BAR_ISSUE','SUPPLIER_MANAGE',...permissionCatalog.filter(p=>p.startsWith('PURCHASE'))]},
        {title:'Bar Counter actions',keys:['BAR_RECEIVE','BAR_RETURN','BAR_CONSUME','BAR_CONFIRM','BAR_WASTE','BAR_EDIT']},
        {title:'Bar reporting',keys:['BAR_REPORT']},
        {title:'Other permissions',keys:permissionCatalog.filter(p=>!p.startsWith('INVENTORY')&&!p.startsWith('BAR_')&&!p.startsWith('PURCHASE')&&p!=='SUPPLIER_MANAGE')}
      ].map(group=><div key={group.title}>
        <h4>{group.title}</h4>
        {group.title==='Inventory areas'&&<p className="small-text muted">Select one or more areas. Issuing requires Main Bar. Receiving, returns and day-end require Bar Counter. Purchases and uploads require a store.</p>}
        <div className="outlet-checkboxes">{permissionCatalog.filter(p=>group.keys.includes(p)).map(permission=><CheckField key={permission}
          label={permissionName(permission)} disabled={permissions===null}
          checked={(permissions??rolePermissions).includes(permission)} onChange={checked=>
            setPermissions(current=>checked?[...(current??[]),permission]:(current??[]).filter(value=>value!==permission))}/>)}</div>
      </div>)}
      {canDiscount && <div className="form-grid"><Field label="Discount limit type"><select value={str('discountLimitType')} onChange={event => set('discountLimitType', event.target.value)}><option value="PERCENT">Percentage</option><option value="AMOUNT">Amount</option></select></Field><Field label={str('discountLimitType') === 'AMOUNT' ? 'Maximum discount per bill (₹)' : 'Maximum discount (%)'} hint={str('discountLimitType') === 'AMOUNT' ? 'This login may discount up to this rupee amount per bill, whether the bill discount is entered as a percentage or amount.' : 'This login may discount up to this percentage of each bill’s item subtotal, whether entered as a percentage or amount.'}><input type="number" min="0" max={str('discountLimitType') === 'PERCENT' ? 100 : 9999999999.99} step="0.01" required value={str('discountLimitValue')} onChange={event => set('discountLimitValue', event.target.value)} /></Field></div>}
    </>}{entity && toggle('active', 'Account is active')}</>}
    {kind === 'printers' && <><div className="form-grid">{text('deviceKey', 'Local device alias', { pattern: '[A-Za-z0-9_-]+', hint: 'A local alias such as kitchen or receipt. No host address or executable.' })}{select('documentType', 'Document type', [{ id: 'KOT', name: 'KOT printer' }, { id: 'BILL', name: 'Receipts' }, { id: 'BOTH', name: 'KOT and bill printer' }])}{select('paperWidth', 'Paper width', [{ id: '58', name: '58 mm' }, { id: '80', name: '80 mm' }])}{text('copies', 'Copies per job', { type: 'number', min: 1, max: 5, step: '1' })}</div>{text('template', 'Receipt / ticket template', { hint: 'Template identifier used by your local print agent, e.g. STANDARD.' })}<div className="form-grid">{toggle('enabled', 'Printer is enabled')}{toggle('isFallback', 'KOT fallback for unmapped categories')}{toggle('isReceipt', 'Print bills on this printer')}</div><div className="notice warning">An enabled receipt printer is required to settle a bill. Configuration alone does not connect or test a physical device; use the Print queue to queue a test.</div></>}
  </fieldset>{action.feedback}<div className="modal-actions"><Button type="button" className="subtle" onClick={onClose} disabled={action.busy}>Back</Button><Button busy={action.busy} disabled={action.blocked}><Save size={16} />{entity ? 'Save changes' : `Create ${singular[kind]}`}</Button></div></form></Modal>;
}
function OutletItemMasterDialog({ outletId, categories, items, onClose, onSaved }: {
  outletId: string; categories: Category[]; items: MenuItem[]; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [priceDraft, setPriceDraft] = useState<Record<string, string>>({});
  const [availabilityDraft, setAvailabilityDraft] = useState<Record<string, boolean>>({});
  const [bulkMode, setBulkMode] = useState('amount');
  const [bulkValue, setBulkValue] = useState('');
  const [bulkAvailability, setBulkAvailability] = useState('keep');
  const format = useMoney();
  const { outlet } = useWorkspace();
  const action = useAction(onClose);
  const visible = items.filter(item => (category === 'all' || itemCategoryIds(item).includes(category)) &&
    `${item.name} ${categories.find(row => row.id === item.category_id)?.name || ''}`.toLowerCase().includes(search.toLowerCase()));
  const chosen = items.filter(item => selected.has(item.id));
  const changes = chosen.flatMap(item => {
    const oldPrice = number(item.price);
    const rawPrice = priceDraft[item.id] ?? String(item.price);
    const nextPrice = rawPrice.trim() === '' ? Number.NaN : Number(rawPrice);
    const oldAvailable = item.available;
    const nextAvailable = availabilityDraft[item.id] ?? oldAvailable;
    const priceChanged = Number.isFinite(nextPrice) && Math.round(nextPrice * 100) !== Math.round(oldPrice * 100);
    const statusChanged = nextAvailable !== oldAvailable;
    if (!priceChanged && !statusChanged) return [];
    return [{ itemId: item.id, name: item.name, oldPrice, nextPrice, oldAvailable, nextAvailable,
      ...(priceChanged ? { expectedPrice: oldPrice, price: nextPrice } : {}),
      ...(statusChanged ? { expectedAvailable: oldAvailable, available: nextAvailable } : {}) }];
  });
  const invalidPrice = chosen.some(item => {
    const raw = priceDraft[item.id];
    if (raw === undefined || raw.trim() === '') return false;
    const value = Number(raw);
    return !Number.isFinite(value) || value < 0 || value > 9999999999.99;
  });
  const applyBulk = () => {
    if (!chosen.length) return;
    const hasRateChange = !!bulkValue.trim();
    const amount = hasRateChange ? Number(bulkValue) : 0;
    if (hasRateChange && !Number.isFinite(amount)) return;
    if (hasRateChange) setPriceDraft(previous => {
      const next = { ...previous };
      for (const item of chosen) {
        const price = number(item.price);
        const value = bulkMode === 'exact' ? amount : bulkMode === 'percent'
          ? Math.round(price * (1 + amount / 100) * 100) / 100
          : Math.round((price + amount) * 100) / 100;
        next[item.id] = String(value);
      }
      return next;
    });
    if (bulkAvailability !== 'keep') setAvailabilityDraft(previous => ({
      ...previous, ...Object.fromEntries(chosen.map(item => [item.id, bulkAvailability === 'active'])),
    }));
  };
  const toggleSelected = (id: string, checked: boolean) => setSelected(previous => {
    const next = new Set(previous);
    if (checked) next.add(id); else next.delete(id);
    return next;
  });
  const selectVisible = (checked: boolean) => setSelected(previous => {
    const next = new Set(previous);
    for (const item of visible) if (checked) next.add(item.id); else next.delete(item.id);
    return next;
  });
  const valid = changes.length > 0 && changes.length <= 200 && !invalidPrice && changes.every(row =>
    (!('price' in row) || (row.nextPrice >= 0 && row.nextPrice <= 9999999999.99)));
  return <Modal title="Outlet item rates & availability" subtitle={`${outlet?.name} · changes apply only to this outlet`} onClose={onClose} wide noClose={action.busy}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!valid) return;
      void action.run(async () => {
        await api.outletPrices({ outletId, changes: changes.map(({ itemId, expectedPrice, price, expectedAvailable, available }) =>
          ({ itemId, ...(expectedPrice !== undefined ? { expectedPrice, price } : {}),
            ...(expectedAvailable !== undefined ? { expectedAvailable, available } : {}) })) });
        await onSaved();
        onClose();
      });
    }}>
      <fieldset disabled={action.blocked}>
        <div className="form-grid">
          <Field label="Category"><select value={category} onChange={event => setCategory(event.target.value)}>
            <option value="all">All categories</option>{categories.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></Field>
          <Field label="Find item"><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search item or category" /></Field>
        </div>
        <div className="card section-card">
          <div className="section-heading"><div><h3>Bulk update selected</h3><p>{selected.size} selected · choose exact rate or an adjustment, then optionally set availability.</p></div></div>
          <div className="form-grid">
            <Field label="Rate change"><select value={bulkMode} onChange={event => setBulkMode(event.target.value)}>
              <option value="amount">Add / reduce amount</option><option value="percent">Increase / reduce percent</option><option value="exact">Set exact rate</option>
            </select></Field>
            <Field label={bulkMode === 'percent' ? 'Percentage' : 'Amount (INR)'}><input type="number" step="0.01" value={bulkValue} onChange={event => setBulkValue(event.target.value)} /></Field>
            <Field label="Availability"><select value={bulkAvailability} onChange={event => setBulkAvailability(event.target.value)}>
              <option value="keep">Keep current status</option><option value="active">Set active</option><option value="inactive">Set inactive</option>
            </select></Field>
          </div>
          <Button type="button" className="secondary" onClick={applyBulk} disabled={!chosen.length || !bulkValue.trim() && bulkAvailability === 'keep'}>Apply to selected</Button>
        </div>
        {selected.size > 200 && <p className="notice error">Select no more than 200 items per save. Filter by category to make smaller batches.</p>}
        {invalidPrice && <p className="notice error">Rates must be valid amounts between ₹0 and ₹9,999,999,999.99.</p>}
        {!!changes.length && <p className="notice info">Previewing changes for {changes.length} selected item{changes.length === 1 ? '' : 's'}.</p>}
        <div className="table-scroll"><table className="data-table">
          <thead><tr><th><input type="checkbox" aria-label="Select visible items" checked={visible.length > 0 && visible.every(item => selected.has(item.id))} onChange={event => selectVisible(event.target.checked)} /></th><th>Item</th><th>Current rate</th><th>New rate</th><th>Active</th></tr></thead>
          <tbody>{visible.map(item => <tr key={item.id}>
            <td><input type="checkbox" aria-label={`Select ${item.name}`} checked={selected.has(item.id)} onChange={event => toggleSelected(item.id,event.target.checked)} /></td>
            <td><strong>{item.name}</strong><small>{categories.find(row => row.id === item.category_id)?.name}</small></td>
            <td>{format(item.price)}</td>
            <td><input aria-label={`New rate for ${item.name}`} type="number" min="0" max="9999999999.99" step="0.01" value={priceDraft[item.id] ?? String(item.price)} onChange={event => { setPriceDraft(previous => ({ ...previous,[item.id]:event.target.value })); setSelected(previous => new Set(previous).add(item.id)); }} /></td>
            <td><CheckField label="Active" checked={availabilityDraft[item.id] ?? item.available} onChange={checked => { setAvailabilityDraft(previous => ({ ...previous,[item.id]:checked })); setSelected(previous => new Set(previous).add(item.id)); }} /></td>
          </tr>)}</tbody>
        </table></div>
        {!visible.length && <Empty title="No matching items" text="Choose another category or search term." />}
      </fieldset>
      {action.feedback}
      <div className="modal-actions"><Button type="button" className="secondary" onClick={onClose}>Cancel</Button>
        <Button type="submit" busy={action.busy} disabled={!valid || action.blocked}>Save {changes.length || ''} item changes</Button>
      </div>
    </form>
  </Modal>;
}

function OutletPriceDialog({ outletId, categories, items, onClose, onSaved }: {
  outletId: string; categories: Category[]; items: MenuItem[]; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const [category, setCategory] = useState('');
  const [mode, setMode] = useState('amount');
  const [value, setValue] = useState('');
  const format = useMoney();
  const { outlet } = useWorkspace();
  const action = useAction(onClose);
  const adjustment = Number(value);
  const selected = items.filter(item => itemCategoryIds(item).includes(category));
  const changes = selected.map(item => {
    const original = Math.round(number(item.price) * 100);
    const next = mode === 'amount' ? original + Math.round(adjustment * 100)
      : Math.round(original * (1 + adjustment / 100));
    return { itemId: item.id, name: item.name, expectedPrice: original / 100, price: next / 100 };
  });
  const valid = !!value && Number.isFinite(adjustment) && adjustment !== 0 && changes.length > 0 &&
    changes.length <= 200 && changes.every(row => row.price >= 0 && row.price <= 9999999999.99) &&
    changes.some(row => row.price !== row.expectedPrice);
  return <Modal title="Bulk outlet prices" subtitle={outlet?.name} onClose={onClose} wide noClose={action.busy}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!valid) return;
      void action.run(async () => {
        await api.outletPrices({ outletId, changes: changes.map(({ itemId, expectedPrice, price }) => ({ itemId, expectedPrice, price })) });
        await onSaved();
        onClose();
      });
    }}>
      <fieldset disabled={action.blocked}>
        <div className="form-grid">
          <Field label="Category"><select value={category} onChange={event => setCategory(event.target.value)} required>
            <option value="">Choose a category</option>{categories.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></Field>
          <Field label="Adjustment type"><select value={mode} onChange={event => setMode(event.target.value)}>
            <option value="amount">Fixed amount (INR)</option><option value="percent">Percentage</option>
          </select></Field>
          <Field label="Adjustment" hint="Enter a negative value to reduce base prices. Variants and modifiers keep their prices.">
            <input type="number" step="0.01" value={value} onChange={event => setValue(event.target.value)} required />
          </Field>
        </div>
        {category && !changes.length && <p role="status">This category has no items in this outlet.</p>}
        {changes.length > 200 && <p className="notice error">A bulk change supports up to 200 items per category.</p>}
        {!!value && changes.some(row => row.price < 0 || row.price > 9999999999.99) && <p className="notice error">Choose an adjustment that keeps all prices within the supported range.</p>}
        {!!changes.length && <div className="table-scroll"><table className="data-table">
          <thead><tr><th>Item</th><th>Current price</th><th>New price</th></tr></thead>
          <tbody>{changes.slice(0, 200).map(row => <tr key={row.itemId}><td>{row.name}</td><td>{format(row.expectedPrice)}</td><td>{format(row.price)}</td></tr>)}</tbody>
        </table></div>}
      </fieldset>
      {action.feedback}
      <div className="modal-actions"><Button type="button" className="secondary" onClick={onClose}>Cancel</Button>
        <Button type="submit" busy={action.busy} disabled={!valid || action.blocked}>Apply prices</Button>
      </div>
    </form>
  </Modal>;
}

function PriceOptions({ title, hint, value, onChange }: { title: string; hint: string; value: PriceOption[]; onChange: (value: PriceOption[]) => void }) {
  return <div className="price-options"><div className="section-heading"><div><h3>{title}</h3><p>{hint}</p></div><button type="button" className="text-button" onClick={() => onChange([...value, { name: '', price: 0 }])}><Plus size={15} />Add</button></div>{value.map((option, i) => <div className="price-option-row" key={i}><Field label={`${title.slice(0, -1)} name`}><input required value={option.name} onChange={e => onChange(value.map((v, n) => n === i ? { ...v, name: e.target.value } : v))} /></Field><Field label="Price"><input type="number" required min={0} step="0.01" value={option.price} onChange={e => onChange(value.map((v, n) => n === i ? { ...v, price: e.target.value } : v))} /></Field><button type="button" className="icon-button" aria-label={`Remove ${title.toLowerCase()} row ${i + 1}`} onClick={() => onChange(value.filter((_, n) => n !== i))}><Trash2 size={17} /></button></div>)}{!value.length && <p className="small-text muted">No {title.toLowerCase()} configured.</p>}</div>;
}
