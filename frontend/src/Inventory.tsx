import { SearchableChoice } from './ResponsiveSections';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowDownToLine, ClipboardList, Download, PackagePlus, Pencil, Plus, RotateCcw, Save, ShoppingCart, Trash2 } from 'lucide-react';
import { api } from './api';
import { Badge, Button, Empty, Field, LoadError, Loading, Modal, PageHeader, PaginatedRows, Refresh, useAction, useLoad, useWorkspace } from './ui';

type Tab = 'issues' | 'stock' | 'recipes' | 'consumption' | 'purchases';
type PurchaseTab = 'new' | 'orders' | 'receiving' | 'returns' | 'suppliers';
type DraftLine = { inventoryItemId: string; quantity: string; unitCost: string };
import { downloadStockTemplate, readStock, type OpeningStockRow } from './stockWorkbook';
type ImportMessage = { tone: 'info' | 'error'; text: string };
const numeric = (value: string) => Number(value || 0);

import { useInventoryDay } from './InventoryDay';
import { BarCounter, Areas, type Area } from './Bar';

export function InventoryPage() {
  const {session,branchId,can}=useWorkspace();
  const areas:Area[]=[];
  if(can('INVENTORY')) areas.push('Kitchen');
  if(can('BAR_VIEW')) areas.push('Main Bar');
  if(can('BAR_COUNTER')) areas.push('Bar Counter');
  const [selected,setArea]=useState<Area>(areas[0]);
  const area=areas.includes(selected)?selected:areas[0];
  const [inventoryBranchId,setInventoryBranchId]=useState(branchId==='ALL'?(session.outlets[0]?.branch_id||''):branchId);
  useEffect(()=>setInventoryBranchId(branchId==='ALL'?(session.outlets[0]?.branch_id||''):branchId),[branchId]);
  return <InventoryWorkspace key={area+inventoryBranchId} {...{area,setArea,inventoryBranchId,setInventoryBranchId}}/>;
}

function InventoryWorkspace({area,setArea,inventoryBranchId,setInventoryBranchId}:{area:Area;setArea:(area:Area)=>void;inventoryBranchId:string;setInventoryBranchId:(id:string)=>void}) {
  const clock=useInventoryDay(inventoryBranchId);
  const store=area==='Main Bar';
  const counter=area==='Bar Counter';
  const [capacity,setCapacity]=useState('');
  const [minimum,setMinimum]=useState('0');
  const { outletId: contextOutletId, session, branchId, can } = useWorkspace();
  const [outletId,setOutletId]=useState(contextOutletId);
  const [importMessage,setImportMessage]=useState<ImportMessage|null>(null);
  const [importPreview,setImportPreview]=useState<OpeningStockRow[]|null>(null);
  const [importFileName,setImportFileName]=useState('');
  const [tab,setTab]=useState<Tab>('stock'); const [menuItemId,setMenuItemId]=useState('');
  const [itemName,setItemName]=useState(''); const [itemUnit,setItemUnit]=useState(''); const [itemEditId,setItemEditId]=useState('');
  const [adjustItem,setAdjustItem]=useState(''); const [adjustQty,setAdjustQty]=useState(''); const [adjustDirection,setAdjustDirection]=useState<'INCREASE'|'DECREASE'>('INCREASE'); const [adjustType,setAdjustType]=useState('COUNT_ADJUSTMENT'); const [adjustReason,setAdjustReason]=useState('');
  const [recipeLines,setRecipeLines]=useState<DraftLine[]>([{inventoryItemId:'',quantity:'',unitCost:''}]);
  const [consumeQty,setConsumeQty]=useState('1'); const [consumeAt,setConsumeAt]=useState(''); const [consumeNote,setConsumeNote]=useState('');
  const [supplierName,setSupplierName]=useState(''); const [supplierPhone,setSupplierPhone]=useState(''); const [supplierEmail,setSupplierEmail]=useState('');
  const [supplierEditId,setSupplierEditId]=useState('');
  const [supplierMessage,setSupplierMessage]=useState('');
  const [purchaseSupplier,setPurchaseSupplier]=useState(''); const [purchaseLines,setPurchaseLines]=useState<DraftLine[]>([{inventoryItemId:'',quantity:'',unitCost:''}]); const [purchaseNotes,setPurchaseNotes]=useState('');
  const [purchaseTab,setPurchaseTab]=useState<PurchaseTab>('orders'); const [editingPurchaseId,setEditingPurchaseId]=useState(''); const [receiveOrderId,setReceiveOrderId]=useState(''); const [receiveQuantities,setReceiveQuantities]=useState<Record<string,string>>({}); const [receiveReference,setReceiveReference]=useState(''); const [receiveNotes,setReceiveNotes]=useState('');
  const [returnOrderId,setReturnOrderId]=useState(''); const [returnQuantities,setReturnQuantities]=useState<Record<string,string>>({}); const [returnReference,setReturnReference]=useState(''); const [returnNotes,setReturnNotes]=useState('');
  const action=useAction();
  const returnAction=useAction();
  useEffect(()=>setOutletId(contextOutletId),[contextOutletId]);

  const accessibleBranchIds=[...new Set(session.outlets.map(value=>value.branch_id))];
  const accessibleBranches=(session.branches||[]).filter(value=>accessibleBranchIds.includes(value.id));
  const branchOutlets=session.outlets.filter(value=>value.branch_id===inventoryBranchId);
  const inventoryBranch=accessibleBranches.find(value=>value.id===inventoryBranchId);
  const stock=useLoad(()=>!counter&&inventoryBranchId?api.inventory(inventoryBranchId):Promise.resolve({items:[],locationId:'',branchId:''}),[inventoryBranchId]);
  const recipes=useLoad(()=>area==='Kitchen'?api.inventoryRecipes(outletId):Promise.resolve({menuItems:[],recipes:[]}),[outletId]);
  const consumptions=useLoad(()=>area==='Kitchen'?api.inventoryConsumptions(inventoryBranchId):Promise.resolve({rows:[]}),[inventoryBranchId]);
  const movements=useLoad(()=>!counter?api.inventoryMovements(inventoryBranchId):Promise.resolve({rows:[]}),[inventoryBranchId]);
  const suppliers=useLoad(()=>!counter&&inventoryBranchId&&(can('PURCHASE')||can('SUPPLIER_MANAGE'))?api.inventorySuppliers(inventoryBranchId):Promise.resolve({suppliers:[]}),[inventoryBranchId,can]);
  const supplierBeingEdited=(suppliers.data?.suppliers||[]).find(supplier=>supplier.id===supplierEditId);
  const purchases=useLoad(()=>!counter&&inventoryBranchId&&can('PURCHASE')?api.inventoryPurchases(inventoryBranchId):Promise.resolve({orders:[]}),[inventoryBranchId,can]);
  const items=(stock.data?.items || []).filter(item=>Boolean(item.bottle_ml)===store);
  const activeItems=useMemo(()=>items.filter(item=>item.active),[items]);
  const activeMenu=recipes.data?.menuItems.filter(item=>item.available) || [];
  const menuRecipe=recipes.data?.recipes.find(recipe=>recipe.menu_item_id===menuItemId);
  const returnOrder=purchases.data?.orders.find(order=>order.id===returnOrderId);
  const receivingOrder=purchases.data?.orders.find(order=>order.id===receiveOrderId);
  const purchaseTabs: {id:PurchaseTab; title:string}[]=[...(can('PURCHASE_CREATE')?[{id:'new' as const,title:'New purchase'}]:[]),{id:'orders',title:'Orders'},...(can('PURCHASE_RECEIVE')?[{id:'receiving' as const,title:'Receive stock'}]:[]),...(can('PURCHASE_RETURN')?[{id:'returns' as const,title:'Supplier returns'}]:[]),...(can('SUPPLIER_MANAGE')?[{id:'suppliers' as const,title:'Suppliers'}]:[])];
  const visiblePurchaseOrders=(purchases.data?.orders||[]).filter(order=>Boolean(order.lines[0]?.bottleMl)===store).filter(order=>purchaseTab==='receiving'?['APPROVED','PARTIAL'].includes(order.status):purchaseTab==='returns'?order.lines.some(line=>Number(line.returnable)>0):true);

  useEffect(()=>{
    if (!menuItemId && activeMenu.length) setMenuItemId(activeMenu[0].id);
  },[activeMenu,menuItemId]);
  useEffect(()=>{
    const recipe=recipes.data?.recipes.find(value=>value.menu_item_id===menuItemId);
    setRecipeLines(recipe?.lines.map(line=>({inventoryItemId:line.inventoryItemId,quantity:String(line.quantity),unitCost:''})) || [{inventoryItemId:'',quantity:'',unitCost:''}]);
  },[menuItemId,recipes.data]);
  useEffect(()=>{if(branchOutlets.length&&!branchOutlets.some(value=>value.id===outletId))setOutletId(branchOutlets[0].id);},[inventoryBranchId]);
  useEffect(()=>{if(tab==='purchases'&&purchaseTabs.length&&!purchaseTabs.some(value=>value.id===purchaseTab))setPurchaseTab(purchaseTabs[0].id);},[tab,purchaseTabs.map(value=>value.id).join('|'),purchaseTab]);

  const reloadAll=()=>{stock.reload();recipes.reload();consumptions.reload();movements.reload();suppliers.reload();purchases.reload();};
  const [reading,setReading]=useState(false);
  const parseStockFile=async(file:File)=>{
    setImportMessage(null);
    setImportPreview(null);
    setImportFileName(file.name);
    action.clear();
    setReading(true);
    try {
      if(!stock.data) throw new Error('Wait for branch stock to finish loading.');
      const {rows,errors}=await readStock(file,store,stock.data.items);
      if(errors.length) {
        setImportMessage({tone:'error',text:errors.slice(0,20).join('\n')+(errors.length>20?'\nAnd '+(errors.length-20)+' more errors.':'')});
        return;
      }
      setImportPreview(rows);
    } catch(error) {setImportMessage({tone:'error',text:error instanceof Error?error.message:'Could not read this stock file.'});}
    finally {setReading(false);}
  };
  const confirmOpeningStock=async()=>{
    if(!importPreview?.length||!inventoryBranchId)return;
    const rows=importPreview;
    const result=await action.run(()=>api.importOpeningStock(inventoryBranchId,rows,store?'MAIN_BAR':'KITCHEN'),`${rows.length} opening stock rows imported.`);
    if(result){setImportPreview(null);setImportMessage(null);reloadAll();}
  };
  const submitPurchaseReturn=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(!returnOrder)return;
    const lines=returnOrder.lines.filter(line=>numeric(returnQuantities[line.id]||'')>0).map(line=>({purchaseLineId:line.id,quantity:numeric(returnQuantities[line.id])}));
    if(!lines.length)return;
    const result=await returnAction.run(()=>api.returnInventoryPurchase(returnOrder.id,lines,returnReference,returnNotes),'Supplier return recorded; branch stock reduced.');
    if(result){setReturnOrderId('');setReturnQuantities({});setReturnReference('');setReturnNotes('');reloadAll();}
  };
  const submitPurchaseEdit=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();if(!editingPurchaseId||!purchaseSupplier)return;
    const lines=purchaseLines.filter(x=>x.inventoryItemId&&numeric(x.quantity)>0).map(x=>({inventoryItemId:x.inventoryItemId,quantity:numeric(x.quantity),unitCost:numeric(x.unitCost)}));
    if(!lines.length)return;
    const result=await action.run(()=>api.updateInventoryPurchase(editingPurchaseId,{supplierId:purchaseSupplier,notes:purchaseNotes,lines}),'Draft purchase order updated.');
    if(result){setEditingPurchaseId('');setPurchaseSupplier('');setPurchaseLines([{inventoryItemId:'',quantity:'',unitCost:''}]);setPurchaseNotes('');reloadAll();setPurchaseTab('orders');}
  };
  const submitReceipt=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();const order=purchases.data?.orders.find(value=>value.id===receiveOrderId);if(!order)return;
    const lines=order.lines.filter(line=>numeric(receiveQuantities[line.id]||'')>0).map(line=>({purchaseLineId:line.id,quantity:numeric(receiveQuantities[line.id])}));if(!lines.length)return;
    const result=await action.run(()=>api.receiveInventoryPurchase(order.id,lines,receiveReference,receiveNotes),'Receipt saved; branch stock updated.');
    if(result){setReceiveOrderId('');setReceiveQuantities({});setReceiveReference('');setReceiveNotes('');reloadAll();setPurchaseTab('orders');}
  };
  const run=async (operation:()=>Promise<unknown>, success:string)=>{const result=await action.run(operation,success);reloadAll();return result;};
  const showError=stock.error||recipes.error||consumptions.error||((tab==='stock')?movements.error:undefined)||((tab==='purchases')?((can('PURCHASE')||can('SUPPLIER_MANAGE'))?suppliers.error:undefined)||(can('PURCHASE')?purchases.error:undefined):undefined);
  const loading=stock.loading||recipes.loading||consumptions.loading||((tab==='stock')&&movements.loading)||((tab==='purchases')&&((can('PURCHASE')&&purchases.loading)||((can('PURCHASE')||can('SUPPLIER_MANAGE'))&&suppliers.loading)));
  const tabs: {id:Tab;title:string;Icon:typeof PackagePlus}[]=[{id:'stock',title:'Stock',Icon:PackagePlus},{id:'recipes',title:'Recipes',Icon:ClipboardList},{id:'consumption',title:'Consumption',Icon:ArrowDownToLine},...((can('PURCHASE')||can('SUPPLIER_MANAGE'))?[{id:'purchases' as const,title:'Purchases',Icon:ShoppingCart}]:[])];

  return <div className="page inventory-page">
    <PageHeader eyebrow="SEPARATE OPERATIONS MODULE" title="Inventory & purchasing" description={`${inventoryBranch?.name || 'Selected branch'} · Stock, purchases and reports are shared by every outlet in this branch.`} actions={area!=='Bar Counter'&&<Refresh onClick={reloadAll} busy={loading} />} />
    {branchId==='ALL'&&<section className="card inventory-scope"><Field label="Inventory branch"><select value={inventoryBranchId} onChange={e=>setInventoryBranchId(e.target.value)}>{accessibleBranches.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}</select></Field><small>Each branch has its own stock, purchase orders and reports.</small></section>}
    {clock.error&&<LoadError error={clock.error} retry={clock.reload}/>}
    {clock.day&&<p>Business date {clock.day.business_date}</p>}
    <Areas area={area} change={setArea}/>
    {counter?<BarCounter businessDay={clock.day?.business_date} branch={inventoryBranchId}/>:<>
    <div className="inventory-tabs" role="tablist">
      {store&&<button type="button" role="tab" aria-selected={tab==='issues'} className={tab==='issues'?'active':''} onClick={()=>setTab('issues')}>{can('BAR_ISSUE')?'Issue bottles':'Transfer history'}</button>}
      {tabs.filter(t=>!store||t.id==='stock'||t.id==='purchases').map(({id,title,Icon})=><button key={id} role="tab" aria-selected={tab===id} className={tab===id?'active':''} onClick={()=>setTab(id)}><Icon size={16}/>{title}</button>)}</div>
    {action.feedback}
    {showError&&<LoadError error={showError} retry={reloadAll}/>}{loading&&!stock.data?<Loading text="Loading inventory records…"/>:null}

    {tab==='issues'&&store&&<BarCounter businessDay={clock.day?.business_date} branch={inventoryBranchId} issuing onTransfer={reloadAll}/>}
    {tab==='stock'&&<>
      {can('INVENTORY_MANAGE')&&<section className="card inventory-form"><div className="section-heading"><div><h2>{itemEditId?'Edit inventory item':'Add inventory item'}</h2><p>{store?'Use a separate item for each bottle size. Choose Opening bottles for initial stock. Issue stock here using Issue bottles.':'Ingredients and supplies are separate from customer-facing menu items.'}</p></div></div><form className="inventory-form-grid" onSubmit={e=>{e.preventDefault();void run(()=>api.saveInventoryItem({name:itemName,baseUnit:store?'bottle':itemUnit,...(store?{bottleMl:Number(capacity),minimumBottles:Number(minimum)}:{}),active:true},itemEditId||undefined).then(()=>{setItemName('');setItemUnit('');setCapacity('');setMinimum('0');setItemEditId('');}), 'Inventory item saved.')}}><Field label={store?"Bottle name":"Ingredient or supply name"}><input value={itemName} onChange={e=>setItemName(e.target.value)} required maxLength={140} placeholder={store?"Brand and size":"Basmati rice"} /></Field>{store?<><Field label="Capacity (ml)"><input type="number" required min="1" max="100000" readOnly={!!itemEditId} value={capacity} onChange={e=>setCapacity(e.target.value)} /></Field><Field label="Minimum bottles"><input type="number" min="0" required value={minimum} onChange={e=>setMinimum(e.target.value)}/></Field></>:<Field label="Base stock unit" hint="Use one consistent unit, such as g, ml, or piece."><input value={itemUnit} onChange={e=>setItemUnit(e.target.value)} required maxLength={24} placeholder="g" /></Field>}<div className="inventory-actions"><Button type="submit" busy={action.busy}><Save size={16}/>{itemEditId?'Save changes':'Add item'}</Button>{itemEditId&&<Button type="button" className="subtle" onClick={()=>{setItemEditId('');setItemName('');setItemUnit('');setCapacity('');setMinimum('0');}}>Cancel edit</Button>}</div></form></section>}
      {can('INVENTORY_MANAGE')&&<section className="card inventory-form"><div className="section-heading"><div><h2>{store?'Opening bottles, corrections and losses':'Record stock correction or loss'}</h2><p>Record count changes, damage, expiry, wastage, or missing stock. Every entry appears in the stock report.</p></div></div><form className="inventory-form-grid" onSubmit={e=>{e.preventDefault();if(!adjustItem)return;void run(()=>api.adjustInventory({branchId:inventoryBranchId,inventoryItemId:adjustItem,quantity:numeric(adjustQty),direction:adjustDirection,reason:adjustReason,movementType:adjustType}).then(()=>{setAdjustQty('');setAdjustReason('');}), 'Branch stock movement recorded.')}}><Field label="Inventory item"><select required value={adjustItem} onChange={e=>setAdjustItem(e.target.value)}><option value="">Select item</option>{activeItems.map(i=><option key={i.id} value={i.id}>{i.name} · {i.base_unit}</option>)}</select></Field><Field label="Movement reason"><select value={adjustType} onChange={e=>{const type=e.target.value;setAdjustType(type);if(['DAMAGE','EXPIRY','WASTAGE','LOSS'].includes(type))setAdjustDirection('DECREASE');if(type==='FOUND'||type==='OPENING')setAdjustDirection('INCREASE');}}>{store&&<option value="OPENING">Opening bottles</option>}<option value="COUNT_ADJUSTMENT">Stock count correction</option><option value="DAMAGE">Damaged</option><option value="EXPIRY">Expired</option><option value="WASTAGE">Wastage</option><option value="LOSS">Lost / missing</option><option value="FOUND">Found stock</option></select></Field>{['COUNT_ADJUSTMENT'].includes(adjustType)?<Field label="Direction"><select value={adjustDirection} onChange={e=>setAdjustDirection(e.target.value as 'INCREASE'|'DECREASE')}><option value="INCREASE">Add stock</option><option value="DECREASE">Remove stock</option></select></Field>:<Field label="Stock effect"><input readOnly value={['FOUND','OPENING'].includes(adjustType)?'Adds stock':'Removes stock'}/></Field>}<Field label="Quantity"><input type="number" min={store?1:0.000001} step={store?1:"any"} required value={adjustQty} onChange={e=>setAdjustQty(e.target.value)}/></Field><Field label="Reason / reference"><input required minLength={3} maxLength={500} value={adjustReason} onChange={e=>setAdjustReason(e.target.value)} placeholder="Explain the correction"/></Field><Button type="submit" busy={action.busy}><Save size={16}/>Record movement</Button></form></section>}
      {can('INVENTORY_UPLOAD')&&<section className="card inventory-form">
        <div className="section-heading"><div><h2>Import opening stock</h2>
          <p>Fill in the {area} sheet. The Example sheet has one sample and is skipped on upload.</p>
          <p>{store?'Whole bottles only. Use Main Bar → Issue bottles to send stock to the counter.':'Kitchen also accepts the original CSV format.'} Only items without stock history in this branch qualify.</p>
        </div><Button className="subtle" disabled={action.busy||reading} onClick={()=>void action.run(()=>downloadStockTemplate(store))}><Download size={15}/>Download {area} Excel template</Button></div>
        <label className="field inventory-upload"><span>Select {area} stock file</span>
          <input type="file" accept={store?'.xlsx':'.xlsx,.csv'} disabled={action.busy||reading||stock.loading||!stock.data} onChange={e=>{const file=e.target.files?.[0];if(file)void parseStockFile(file);e.currentTarget.value='';}}/>
          <small>{reading?'Checking stock…':'Up to 500 rows and 5 MB per file.'}</small>
        </label>
        {importMessage&&<div className="notice error" style={{whiteSpace:'pre-line',overflowWrap:'anywhere'}} role="alert">{importMessage.text}</div>}
        {importPreview&&<div className="inventory-import-preview">
          <div className="section-heading"><div><h3>{inventoryBranch?.name} · {area} · {importFileName}</h3><p>{importPreview.length} validated item rows. Stock will not change until you confirm.</p></div><Button type="button" className="subtle" disabled={action.busy} onClick={()=>{setImportPreview(null);setImportMessage(null);setImportFileName('');}}>Cancel import</Button></div>
          <div className="table-scroll inventory-import-preview-table"><table className="data-table compact-records">
            <thead><tr><th>Row</th><th>Item</th><th>{store?'Bottle size (ml)':'Unit'}</th><th>{store?'Opening bottles':'Opening quantity'}</th><th>{store?'Purchase rate':'Unit cost'}</th>{store&&<th>Minimum bottles</th>}</tr></thead>
            <tbody><PaginatedRows rows={importPreview} columns={store?6:5} renderRow={row=><tr key={row.rowNumber}>
              <td data-label="Row">{row.rowNumber}</td><td data-label="Item">{row.name}</td>
              <td data-label={store?'Bottle size (ml)':'Unit'}>{row.bottleMl??row.baseUnit}</td>
              <td data-label={store?'Opening bottles':'Opening quantity'}>{row.quantity}</td>
              <td data-label={store?'Purchase rate':'Unit cost'}>{row.unitCost??'—'}</td>
              {store&&<td data-label="Minimum bottles">{row.minimumBottles}</td>}
            </tr>}/></tbody>
          </table></div>
          <div className="inventory-actions"><Button type="button" busy={action.busy} disabled={action.busy||!importPreview.length} onClick={()=>void confirmOpeningStock()}><PackagePlus size={16}/>Add opening stock ({importPreview.length})</Button></div>
        </div>}
        
      </section>}
      <section className="card"><div className="section-heading"><div><h2>Branch stock on hand</h2><p>One shared balance used by all outlets in {inventoryBranch?.name || 'this branch'}.</p></div></div>{items.length?<div className="table-scroll"><table className="data-table"><thead><tr><th>Item</th><th>Unit</th><th>On hand</th><th>Status</th>{can('INVENTORY_MANAGE')&&<th>Manage</th>}</tr></thead><tbody><PaginatedRows rows={items} columns={can('INVENTORY_MANAGE')?5:4} renderRow={item=><tr key={item.id}><td><strong>{item.name}</strong></td><td>{item.base_unit} {store&&item.bottle_ml+" ml"}</td><td>{Number(item.stock).toLocaleString(undefined,{maximumFractionDigits:3})}</td><td><Badge status={item.active?'AVAILABLE':'DISABLED'}>{item.active?'Active':'Inactive'}</Badge>{store&&item.stock<=item.minimum_bottles&&<strong> Low stock</strong>}</td>{can('INVENTORY_MANAGE')&&<td><div className="inventory-row-actions"><Button className="subtle" disabled={action.busy} onClick={()=>{setItemEditId(item.id);setItemName(item.name);setItemUnit(item.base_unit);setCapacity(String(item.bottle_ml||""));setMinimum(String(item.minimum_bottles||0));window.scrollTo({top:0,behavior:'smooth'});}}><Pencil size={14}/>Edit</Button><Button className="subtle" disabled={action.busy} onClick={()=>void run(()=>api.saveInventoryItem({name:item.name,baseUnit:item.base_unit,bottleMl:item.bottle_ml,minimumBottles:item.minimum_bottles,active:!item.active},item.id),item.active?'Item deactivated; its history and stock are preserved.':'Item activated.')}>{item.active?'Deactivate':'Activate'}</Button></div></td>}</tr>} /></tbody></table></div>:<Empty title="No inventory items yet" text={store?"Add a bottle above to begin.":"Add ingredients or use the Excel template to import opening stock for many items at once."}/>}</section>
    </>}

    {tab==='recipes'&&<>
      <section className="card inventory-form"><div className="section-heading"><div><h2>Menu item recipes</h2><p>Select an existing POS item and set ingredient quantity per one menu item. Recipe units follow each ingredient’s base unit.</p></div></div>
        {branchOutlets.length>1&&<Field label="POS outlet for recipe"><select value={outletId} onChange={e=>setOutletId(e.target.value)}>{branchOutlets.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}</select></Field>}
        {!activeMenu.length?<Empty title="No active POS items found" text="Create menu items in Masters first. This module only reads the existing menu catalog."/>:<form onSubmit={e=>{e.preventDefault();void run(()=>api.saveInventoryRecipe({outletId,menuItemId,active:true,lines:recipeLines.filter(x=>x.inventoryItemId&&numeric(x.quantity)>0).map(x=>({inventoryItemId:x.inventoryItemId,quantity:numeric(x.quantity)}))}), 'Recipe saved. No stock is deducted until you post a separate consumption record.')}}>
          <div className="field"><span>POS menu item</span><SearchableChoice label="POS menu item" value={menuItemId} choices={activeMenu.map(m=>({value:m.id,label:m.name}))} onChange={setMenuItemId} required /></div>
          <div className="table-scroll recipe-line-scroll"><table className="data-table"><thead><tr><th>Ingredient</th><th>Quantity per menu item</th><th>Unit</th><th/></tr></thead><tbody>{recipeLines.map((line,index)=><tr key={index}><td><SearchableChoice label={'Ingredient ' + (index+1)} value={line.inventoryItemId} required placeholder="Select ingredient" choices={activeItems.map(i=>({value:i.id,label:i.name}))} onChange={value=>setRecipeLines(v=>v.map((x,i)=>i===index?{...x,inventoryItemId:value}:x))} /></td><td><input type="number" min="0.000001" step="any" required value={line.quantity} onChange={e=>setRecipeLines(v=>v.map((x,i)=>i===index?{...x,quantity:e.target.value}:x))}/></td><td>{activeItems.find(i=>i.id===line.inventoryItemId)?.base_unit||'—'}</td><td><button type="button" className="icon-button" aria-label="Remove ingredient" onClick={()=>setRecipeLines(v=>v.length>1?v.filter((_,i)=>i!==index):[{inventoryItemId:'',quantity:'',unitCost:''}])}><Trash2 size={16}/></button></td></tr>)}</tbody></table></div>
          <div className="inventory-actions"><Button type="button" className="subtle" onClick={()=>setRecipeLines(v=>[...v,{inventoryItemId:'',quantity:'',unitCost:''}])}><Plus size={15}/>Add ingredient</Button><Button type="submit" busy={action.busy}><Save size={16}/>{menuRecipe?'Update recipe':'Save recipe'}</Button></div>
        </form>}
      </section>
      <section className="card"><div className="section-heading"><div><h2>Saved recipes</h2><p>Recipe quantities apply to each manually recorded menu item.</p></div></div>{recipes.data?.recipes.length?<div className="table-scroll"><table className="data-table"><thead><tr><th>POS item</th><th>Ingredients per item</th><th>Recipe</th></tr></thead><tbody><PaginatedRows rows={recipes.data.recipes} columns={3} renderRow={r=><tr key={r.id}><td>{r.menu_item_name}</td><td>{r.lines.map(l=>`${l.name}: ${l.quantity} ${l.unit}`).join(' · ')}</td><td><Badge status={r.active?'AVAILABLE':'DISABLED'}>{r.active?'Active':'Inactive'}</Badge></td></tr>} /></tbody></table></div>:<Empty title="No recipes saved" text="Map a POS item to its ingredient quantities to enable manual consumption posting."/>}</section>
    </>}

    {tab==='consumption'&&<>
      <section className="card inventory-form"><div className="section-heading"><div><h2>Record menu consumption</h2><p>Choose the outlet menu item and quantity. Its recipe is deducted from this branch’s shared stock.</p></div></div>{branchOutlets.length>1&&<Field label="POS outlet"><select value={outletId} onChange={e=>setOutletId(e.target.value)}>{branchOutlets.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}</select></Field>}<form className="inventory-form-grid" onSubmit={e=>{e.preventDefault();if(!menuItemId)return;void run(()=>api.postInventoryConsumption({outletId,menuItemId,menuQuantity:Number(consumeQty),note:consumeNote,businessAt:consumeAt?new Date(consumeAt+'+05:30').toISOString():undefined}).then(()=>{setConsumeNote('');setConsumeAt('');}), 'Consumption saved and branch stock deducted.')}}><div className="field"><span>POS menu item</span><SearchableChoice label="POS menu item" value={menuItemId} choices={activeMenu.map(m=>({value:m.id,label:m.name}))} onChange={setMenuItemId} placeholder="Select menu item" required /></div><Field label="Menu quantity"><input type="number" min="1" step="1" required value={consumeQty} onChange={e=>setConsumeQty(e.target.value)}/></Field><Field label="Consumption time (IST, blank for now)"><input type="datetime-local" value={consumeAt} onChange={e=>setConsumeAt(e.target.value)}/></Field><Field label="Note (optional)"><input value={consumeNote} onChange={e=>setConsumeNote(e.target.value)} maxLength={500} placeholder="Shift / reason / reference"/></Field><Button type="submit" busy={action.busy} disabled={!menuRecipe?.active}><ArrowDownToLine size={16}/>Deduct ingredients</Button></form>{!menuRecipe?.active&&<p className="inventory-hint">Save an active recipe for the selected POS item before posting consumption.</p>}</section>
    </>}

    {tab==='purchases'&&<>
      <div className="inventory-tabs purchase-stage-tabs" role="tablist" aria-label="Purchase workflow">{purchaseTabs.map(value=><button key={value.id} role="tab" aria-selected={purchaseTab===value.id} className={purchaseTab===value.id?'active':''} onClick={()=>setPurchaseTab(value.id)}>{value.title}</button>)}</div>
      {purchaseTab==='suppliers'&&can('SUPPLIER_MANAGE')&&<section className="card inventory-form"><div className="section-heading"><div><h2>{supplierEditId?'Edit supplier':'Suppliers'}</h2><p>Add and update supplier details used by purchases across this branch.</p></div></div><form className="inventory-form-grid" onSubmit={e=>{e.preventDefault();void run(()=>api.saveInventorySupplier(inventoryBranchId,{name:supplierName,contactName:supplierBeingEdited?.contact_name||'',phone:supplierPhone,email:supplierEmail,taxNumber:supplierBeingEdited?.tax_number||'',notes:supplierBeingEdited?.notes||'',active:true},supplierEditId||undefined).then(()=>{setSupplierName('');setSupplierPhone('');setSupplierEmail('');setSupplierEditId('');setSupplierMessage('');}), 'Supplier saved.')}}><Field label="Supplier name"><input required value={supplierName} onChange={e=>setSupplierName(e.target.value)} maxLength={160}/></Field><Field label="Phone"><input value={supplierPhone} onChange={e=>setSupplierPhone(e.target.value)} maxLength={40}/></Field><Field label="Email"><input type="email" value={supplierEmail} onChange={e=>setSupplierEmail(e.target.value)} maxLength={254}/></Field><Button type="submit" busy={action.busy}><Plus size={16}/>{supplierEditId?'Save supplier':'Add supplier'}</Button>{supplierEditId&&<Button type="button" className="subtle" onClick={()=>{setSupplierEditId('');setSupplierName('');setSupplierPhone('');setSupplierEmail('');}}>Cancel edit</Button>}</form>{supplierMessage&&<div className="notice info" role="status">{supplierMessage}</div>}{(suppliers.data?.suppliers||[]).length>0&&<div className="table-scroll inventory-supplier-list"><table className="data-table"><thead><tr><th>Supplier</th><th>Phone</th><th>Email</th><th>Status</th><th>Manage</th></tr></thead><tbody><PaginatedRows rows={suppliers.data?.suppliers||[]} columns={5} renderRow={supplier=><tr key={supplier.id}><td><strong>{supplier.name}</strong></td><td>{supplier.phone||'—'}</td><td>{supplier.email||'—'}</td><td><Badge status={supplier.active?'ACTIVE':'INACTIVE'}>{supplier.active?'Active':'Inactive'}</Badge></td><td><div className="inventory-row-actions"><Button className="subtle" disabled={action.busy} onClick={()=>{setSupplierEditId(supplier.id);setSupplierName(supplier.name);setSupplierPhone(supplier.phone||'');setSupplierEmail(supplier.email||'');window.scrollTo({top:0,behavior:'smooth'});}}><Pencil size={15}/>Edit</Button><Button className="subtle" disabled={action.busy} onClick={()=>{if(!window.confirm(`Remove supplier “${supplier.name}”? Suppliers with purchase history will be deactivated so old purchase records stay intact.`))return;void run(()=>api.deleteInventorySupplier(inventoryBranchId,supplier.id).then(result=>{setSupplierMessage(result.status==='DEACTIVATED'?`${supplier.name} has purchase history, so it was deactivated and kept in past reports.`:`${supplier.name} was deleted.`);}), 'Supplier removed.');}}><Trash2 size={15}/>{supplier.active?'Delete':'Delete'}</Button></div></td></tr>} /></tbody></table></div>}</section>}
      {purchaseTab==='new'&&can('PURCHASE_CREATE')&&<section className="card inventory-form"><div className="section-heading"><div><h2>{editingPurchaseId?'Edit draft purchase order':'Create branch purchase order'}</h2><p>Draft orders do not affect stock. Add, remove, or change item quantities and costs before approval.</p></div></div><form onSubmit={e=>{e.preventDefault();if(editingPurchaseId){void submitPurchaseEdit(e);return;}if(!purchaseSupplier)return;const lines=purchaseLines.filter(x=>x.inventoryItemId&&numeric(x.quantity)>0).map(x=>({inventoryItemId:x.inventoryItemId,quantity:numeric(x.quantity),unitCost:numeric(x.unitCost)}));void run(()=>api.createInventoryPurchase({branchId:inventoryBranchId,supplierId:purchaseSupplier,notes:purchaseNotes,lines}).then(()=>{setPurchaseNotes('');setPurchaseSupplier('');setPurchaseLines([{inventoryItemId:'',quantity:'',unitCost:''}]);setPurchaseTab('orders');}), 'Branch purchase order created.')}}><Field label="Supplier"><select required value={purchaseSupplier} onChange={e=>setPurchaseSupplier(e.target.value)}><option value="">Select supplier</option>{(suppliers.data?.suppliers||[]).filter(s=>s.active).map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></Field><div className="table-scroll recipe-line-scroll"><table className="data-table"><thead><tr><th>Inventory item</th><th>Order quantity</th><th>Unit cost</th><th/></tr></thead><tbody>{purchaseLines.map((line,index)=><tr key={index}><td><select required value={line.inventoryItemId} onChange={e=>setPurchaseLines(v=>v.map((x,i)=>i===index?{...x,inventoryItemId:e.target.value}:x))}><option value="">Select item</option>{activeItems.map(i=><option key={i.id} value={i.id}>{i.name} ({i.base_unit})</option>)}</select></td><td><input type="number" min="0.000001" step="any" required value={line.quantity} onChange={e=>setPurchaseLines(v=>v.map((x,i)=>i===index?{...x,quantity:e.target.value}:x))}/></td><td><input type="number" min="0" step="0.01" required value={line.unitCost} onChange={e=>setPurchaseLines(v=>v.map((x,i)=>i===index?{...x,unitCost:e.target.value}:x))}/></td><td><button type="button" className="icon-button" aria-label="Remove purchase line" onClick={()=>setPurchaseLines(v=>v.length>1?v.filter((_,i)=>i!==index):[{inventoryItemId:'',quantity:'',unitCost:''}])}><Trash2 size={16}/></button></td></tr>)}</tbody></table></div><div className="inventory-actions"><Button type="button" className="subtle" onClick={()=>setPurchaseLines(v=>[...v,{inventoryItemId:'',quantity:'',unitCost:''}])}><Plus size={15}/>Add line</Button><Field label="Notes"><input value={purchaseNotes} onChange={e=>setPurchaseNotes(e.target.value)} maxLength={2000}/></Field><Button type="submit" busy={action.busy} disabled={!activeItems.length||!suppliers.data?.suppliers.some(s=>s.active)}><ShoppingCart size={16}/>{editingPurchaseId?'Save draft changes':'Create draft order'}</Button>{editingPurchaseId&&<Button type="button" className="subtle" onClick={()=>{setEditingPurchaseId('');setPurchaseSupplier('');setPurchaseLines([{inventoryItemId:'',quantity:'',unitCost:''}]);setPurchaseNotes('');setPurchaseTab('orders');}}>Cancel edit</Button>}</div></form></section>}
      {purchaseTab==='orders'&&can('PURCHASE')&&<section className="card">
        <div className="section-heading"><div><h2>Purchase orders</h2><p>Review drafts, approve orders, and track received versus pending quantities for this branch.</p></div></div>
        {visiblePurchaseOrders.length?<div className="table-scroll purchase-orders-table mobile-card-table" aria-label="Purchase orders"><table className="data-table"><thead><tr><th>PO number</th><th>Supplier</th><th>Created</th><th>Status</th><th>Items and quantities</th><th>Actions</th></tr></thead><tbody>
          {visiblePurchaseOrders.map(order=><tr key={order.id}>
            <td data-label="PO number"><strong>{order.order_number}</strong></td>
            <td data-label="Supplier">{order.supplier_name}</td>
            <td data-label="Created">{new Date(order.created_at).toLocaleString()}</td>
            <td data-label="Status"><Badge status={order.status}>{order.status}</Badge></td>
            <td data-label="Items and quantities"><ul className="purchase-order-items">{order.lines.map(line=><li key={line.id}><strong>{line.item}</strong><small>Ordered {line.ordered} {line.unit} · Received {line.received} · Pending {Math.max(0,Number(line.ordered)-Number(line.received))} · Returned {line.returned} · Unit cost {Number(line.unitCost).toFixed(2)}</small></li>)}</ul></td>
            <td data-label="Actions"><div className="inventory-row-actions">{order.status==='DRAFT'&&can('PURCHASE_EDIT')&&<Button className="subtle" disabled={action.busy} onClick={()=>{setEditingPurchaseId(order.id);setPurchaseSupplier(order.supplier_id);setPurchaseNotes(order.notes||'');setPurchaseLines(order.lines.map(line=>({inventoryItemId:line.inventoryItemId,quantity:String(line.ordered),unitCost:String(line.unitCost)})));setPurchaseTab('new');}}><Pencil size={15}/>Edit draft</Button>}{order.status==='DRAFT'&&can('PURCHASE_APPROVE')&&<Button disabled={action.busy} onClick={()=>void run(()=>api.approveInventoryPurchase(order.id),'Purchase order approved.')}><Save size={15}/>Approve order</Button>}</div></td>
          </tr>)}
        </tbody></table></div>:<Empty title="No purchase orders" text="Create a draft order to begin purchasing for this branch."/>}
      </section>}
      {purchaseTab==='receiving'&&can('PURCHASE_RECEIVE')&&<section className="card"><div className="section-heading"><div><h2>Receive stock</h2><p>Record only the quantities physically delivered. Remaining quantities stay pending and can be received later.</p></div></div>{visiblePurchaseOrders.length?<div className="purchase-order-list">{visiblePurchaseOrders.map(order=><article className="purchase-order" key={order.id}><div className="purchase-order-heading"><strong>{order.order_number} · {order.supplier_name}</strong><Badge status={order.status}>{order.status}</Badge></div><div className="table-scroll"><table className="data-table"><thead><tr><th>Item</th><th>Ordered</th><th>Received</th><th>Pending</th></tr></thead><tbody>{order.lines.map(line=><tr key={line.id}><td>{line.item} ({line.unit})</td><td>{line.ordered}</td><td>{line.received}</td><td>{Math.max(0,Number(line.ordered)-Number(line.received))}</td></tr>)}</tbody></table></div><div className="inventory-actions"><Button onClick={()=>{setReceiveOrderId(order.id);setReceiveQuantities({});setReceiveReference('');setReceiveNotes('');action.clear();}}><PackagePlus size={15}/>Receive delivered items</Button></div></article>)}</div>:<Empty title="Nothing pending receipt" text="Approved orders with pending quantities will appear here."/>}{receivingOrder&&<form className="card inventory-form" onSubmit={event=>void submitReceipt(event)}><div className="section-heading"><div><h3>Receipt for {receivingOrder.order_number}</h3><p>Enter the quantity delivered now. Leave undelivered items at zero.</p></div></div><div className="table-scroll recipe-line-scroll"><table className="data-table"><thead><tr><th>Item</th><th>Pending</th><th>Receive now</th></tr></thead><tbody>{receivingOrder.lines.filter(line=>Number(line.ordered)>Number(line.received)).map(line=><tr key={line.id}><td>{line.item} ({line.unit})</td><td>{Number(line.ordered)-Number(line.received)}</td><td><input aria-label={`Receive ${line.item}`} type="number" min="0" max={Number(line.ordered)-Number(line.received)} step="any" value={receiveQuantities[line.id]||''} onChange={event=>setReceiveQuantities(value=>({...value,[line.id]:event.target.value}))}/></td></tr>)}</tbody></table></div><div className="inventory-form-grid"><Field label="Delivery note / invoice reference"><input value={receiveReference} onChange={event=>setReceiveReference(event.target.value)} maxLength={100}/></Field><Field label="Receipt notes"><input value={receiveNotes} onChange={event=>setReceiveNotes(event.target.value)} maxLength={2000}/></Field></div><div className="inventory-actions"><Button type="button" className="subtle" disabled={action.busy} onClick={()=>setReceiveOrderId('')}>Cancel</Button><Button type="submit" busy={action.busy} disabled={action.busy||!receivingOrder.lines.some(line=>numeric(receiveQuantities[line.id]||'')>0)}><Save size={15}/>Save receipt</Button></div></form>}</section>}
      {purchaseTab==='returns'&&can('PURCHASE_RETURN')&&<section className="card"><div className="section-heading"><div><h2>Supplier returns</h2><p>Review received stock that can be returned. Returned quantity is deducted from branch stock and kept in the movement history.</p></div></div>{visiblePurchaseOrders.length?<div className="purchase-order-list">{visiblePurchaseOrders.map(order=><article className="purchase-order" key={order.id}><div className="purchase-order-heading"><strong>{order.order_number} · {order.supplier_name}</strong><Badge status={order.status}>{order.status}</Badge></div><div className="table-scroll"><table className="data-table"><thead><tr><th>Item</th><th>Received</th><th>Returned</th><th>Returnable</th></tr></thead><tbody>{order.lines.map(line=><tr key={line.id}><td>{line.item} ({line.unit})</td><td>{line.received}</td><td>{line.returned}</td><td>{line.returnable}</td></tr>)}</tbody></table></div><div className="inventory-actions"><Button className="subtle" onClick={()=>{setReturnOrderId(order.id);setReturnQuantities({});setReturnReference('');setReturnNotes('');returnAction.clear();}}><RotateCcw size={15}/>Record supplier return</Button></div></article>)}</div>:<Empty title="No returnable purchases" text="Received quantities that have not already been returned will appear here."/>}</section>}      {can('PURCHASE_RETURN')&&returnOrder&&<Modal title="Return items to supplier" subtitle={`${returnOrder.order_number} · ${returnOrder.supplier_name}. Return quantities cannot exceed the received quantity or current stock.`} onClose={()=>{if(!returnAction.busy)setReturnOrderId('');}} wide>
        <form onSubmit={event=>void submitPurchaseReturn(event)}>
          <div className="table-scroll recipe-line-scroll"><table className="data-table"><thead><tr><th>Item</th><th>Received</th><th>Already returned</th><th>Returnable</th><th>Return now</th></tr></thead><tbody>{returnOrder.lines.filter(line=>Number(line.returnable)>0).map(line=><tr key={line.id}><td>{line.item} ({line.unit})</td><td>{line.received}</td><td>{line.returned}</td><td>{line.returnable}</td><td><input aria-label={`Return quantity for ${line.item}`} type="number" min="0" max={line.returnable} step="any" value={returnQuantities[line.id]||''} onChange={event=>setReturnQuantities(value=>({...value,[line.id]:event.target.value}))}/></td></tr>)}</tbody></table></div>
          <div className="inventory-form-grid"><Field label="Supplier return / credit note reference"><input value={returnReference} onChange={event=>setReturnReference(event.target.value)} maxLength={100} placeholder="Optional reference"/></Field><Field label="Notes"><input value={returnNotes} onChange={event=>setReturnNotes(event.target.value)} maxLength={2000} placeholder="Return reason"/></Field></div>
          {returnAction.feedback}<div className="inventory-actions"><Button type="button" className="subtle" disabled={returnAction.busy} onClick={()=>setReturnOrderId('')}>Cancel</Button><Button type="submit" busy={returnAction.busy} disabled={returnAction.busy||!returnOrder.lines.some(line=>numeric(returnQuantities[line.id]||'')>0)}><RotateCcw size={16}/>Record supplier return</Button></div>
        </form>
      </Modal>}
    </>}
    </>}
  </div>;
}
