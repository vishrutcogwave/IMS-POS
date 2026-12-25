'use strict'
const $ = s => document.querySelector(s)
const main=$('main'), dialog=$('dialog'), topbar=$('header'), bottom=$('footer'), nav=$('nav')
const paths={
  Inbox:'M3 17h18M5 14a7 7 0 1 1 14 0H5M12 5V3M9 20h6',
  Tables:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  KOT:'M5 3h14v18l-3-2-4 2-4-2-3 2zM9 8h6M9 12h6',
  More:'M4 7h16M4 12h16M4 17h16',
  refresh:'M20 11a8 8 0 1 0-2 6M20 4v7h-7', back:'M15 5l-7 7 7 7',
  close:'M6 6l12 12M6 18L18 6', plus:'M5 12h14M12 5v14'
}
const icon=k=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const money=v=>Number(v??0).toLocaleString('en-IN',{style:'currency',currency:'INR'})
const btn=(label,a,id='',cls='')=>`<button type="button" data-a="${a}" data-id="${esc(id)}" class="${cls}">${label}</button>`
const empty=(title,text)=>`<section class="empty">${icon('Inbox')}<h2>${title}</h2><p>${text}</p></section>`
const pick=(rows,id)=>rows?.find(r=>r.id===id)
const options=(rows,id)=>rows.map(x=>`<option value="${esc(x.id)}" ${x.id===id?'selected':''}>${esc(x.name)}</option>`).join('')
const table=x=>esc([x.table_section,x.table_name||x.service_mode].filter(Boolean).join(' · '))
const pending=o=>o?.items?.filter(i=>!i.cancelled && i.quantity>i.sent_quantity)||[]
const clock=v=>new Date(v).toLocaleTimeString('en-IN',{hour:'numeric',minute:'2-digit'})
const calls=new Map()
let seq=0, locked=false, loading=false, epoch=0, toastTimer, lastRefresh=0, lastActivity=0
let auth, outlet, catalog, day, requests=[], orders=[], tickets=[], current, tableId, details
let screen='Inbox', previous='Tables', group='', category='', search='', section='', offline='', steward='', modal
const can=p=>auth?.user.permissions.includes(p)
const hasQR=()=>can('QR_REQUESTS')&&auth.tenant.qr_ordering_enabled
const closed=()=>day?.managed&&!day.active
const waiters=()=>catalog.stewards.filter(s=>s.active)
const unsent=()=>orders.filter(o=>o.status==='OPEN'&&pending(o).length)
const api=(path,data,method=data?'POST':'GET')=>new Promise((resolve,reject)=>{
  calls.set(++seq,{resolve,reject})
  Waiter.request(seq,method,path,JSON.stringify(data||{}),Date.now()-lastActivity<5000)
})
window.reply=(id,code,raw)=>{
  const c=calls.get(id)
  if (!c) return
  calls.delete(id)
  if (code===200) {
    try { c.resolve(JSON.parse(raw)) } catch { c.reject(new Error('Unexpected POS response')) }
  } else c.reject(Object.assign(new Error(raw),{code}))
}
function toast(message) {
  clearTimeout(toastTimer)
  const t=$('#toast')
  t.textContent=message
  t.hidden=false
  toastTimer=setTimeout(()=>t.hidden=true,4500)
}
function dismiss(){dialog.close();modal=null}
function sheet(title,content,label,action){
  modal=action
  dialog.innerHTML=`<form><div class="row"><h2>${esc(title)}</h2>${btn(icon('close')+'<span hidden>Close</span>','dismiss','','quiet')}</div>
    ${content}<p id="formError" class="warn" role="alert"></p>
    <div class="actions"><button type="submit" class="primary">${esc(label)}</button></div></form>`
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop=0
}
function renderLogin(message=''){
  epoch++; auth=outlet=catalog=current=details=day=null; requests=[];orders=[];tickets=[];steward=''
  dismiss()
  topbar.innerHTML=bottom.innerHTML=nav.innerHTML=''
  main.innerHTML=`<div class="login"><div class="brand">${icon('Inbox')}</div>
    <h1>POS Waiter</h1><p>Table service &amp; kitchen tickets</p>
    <section><form id="login">
    <label>Property ID<input required autocomplete="organization" name="tenantSlug" autocapitalize="none"></label>
    <label>Staff email<input type="email" required autocomplete="username" name="email"></label>
    <label>Password<input type="password" required autocomplete="current-password" name="password"></label>
    <p class="warn" id="formError">${esc(message)}</p>
    <button class="primary wide">Sign in</button></form></section></div>`
}
async function signout(message=''){
  Waiter.monitor('')
  try {await api('/auth/logout',{})} catch {}
  renderLogin(message)
}
async function enter(session){
  auth=session
  if (!can('ORDER') || !auth.outlets.length) return signout('Ask the owner for order access and an outlet.')
  const chosen=pick(auth.outlets,Waiter.outlet())
  if (chosen||auth.outlets.length===1) return selectOutlet((chosen||auth.outlets[0]).id)
  chooseOutlet()
}
function chooseOutlet(){
  topbar.innerHTML=nav.innerHTML=bottom.innerHTML=''
  main.innerHTML=`<h1>Choose outlet</h1><p>${esc(auth.tenant.name)}</p><div class="stack">${auth.outlets.map(o=>btn(esc([o.branch_name,o.name].filter(Boolean).join(' · ')),'choose',o.id)).join('')}${btn('Sign out','logout')}</div>`
}
async function selectOutlet(id){
  epoch++; dismiss(); current=details=day=catalog=null; steward=search=category=group=section=''
  requests=[];orders=[];tickets=[]
  outlet=pick(auth.outlets,id)
  screen=hasQR()?'Inbox':'Tables'
  Waiter.monitor(hasQR()?id:'')
  main.innerHTML='<p>Loading the outlet…</p>'
  await refresh(true)
}
async function refresh(full=false){
  if (!outlet||(!full&&(loading||locked||dialog.open||document.hidden))) return
  const turn=++epoch
  loading=true
  const q='?outletId='+outlet.id
  try {
    const menu=full||!catalog||Date.now()-lastRefresh>60000
    const [next,queue,active,state,kots,order]=await Promise.all([
      menu?api('/catalog'+q):catalog,hasQR()?api('/qr/requests'+q+'&pendingOnly=true'):[],
      api('/orders'+q),api('/business-day?branchId='+outlet.branch_id),
      screen==='KOT'||screen==='Cart'?api('/waiter/tickets'+q):tickets,
      screen==='Cart'&&current?api('/orders/'+current.id):null
    ])
    if (turn!==epoch) return
    if (menu) lastRefresh=Date.now()
    catalog=next;requests=queue;orders=active;day=state;tickets=kots;offline=''
    if (order) current=order
    if (current&&screen==='Menu'&&current.status!=='DRAFT') {
      current=pick(orders,current.id)
      if (!current||current.status!=='OPEN'||current.table_id!==tableId||closed()) {
        dismiss(); current=null; search='';screen='Tables'
        toast('Table changed. Select a table again.')
      }
    }
    if (!waiters().some(w=>w.id===steward)) steward=waiters().find(w=>w.name===auth.user.name)?.id||''
    if (dialog.open&&!full) return
    draw(false)
  } catch (e) {
    if (turn!==epoch) return
    if (e.code===401) return renderLogin(e.message)
    offline=e.message
    if (!catalog) {
      main.innerHTML=`<p class="warn">${esc(offline)}</p>${btn('Retry','refresh')} ${btn('Sign out','logout')}`
    } else chrome()
    if (full) toast(e.message)
  } finally {if (turn===epoch) loading=false}
}
async function work(task){
  if (locked) return
  locked=true
  document.body.classList.add('working')
  try { await task() }
  catch(e){
    if (e.code===401) renderLogin(e.message)
    else if (e.code===409||e.code===404||e.code===0&&outlet) {
      dismiss();toast(e.message);await refresh(true)
    } else if ($('#formError')) $('#formError').textContent=e.message
    else toast(e.message)
  } finally {locked=false; document.body.classList.remove('working')}
}
function go(next){
  epoch++;loading=false; dismiss();screen=next; draw()
}
function chrome(){
  const counts={Inbox:requests.length,KOT:unsent().length}
  const sub=['Menu','Cart'].includes(screen)
  const name=sub?pick(catalog.tables,tableId)?.name||current?.order_number:outlet.name
  const sound=hasQR()&&Waiter.soundIssue()
  topbar.innerHTML=`<div class="row">${sub?btn(icon('back'),'back','','quiet'):''}
    <div class="grow"><div class="eyebrow">${esc(sub?screen:auth.tenant.name)}</div><strong>${esc(name)}</strong></div>
    ${btn(icon('refresh')+'<span hidden>Refresh</span>','refresh','','quiet')}</div>
    ${offline?'<div class="warn">'+esc(offline)+'</div>':''}
    ${closed()?'<div class="warn">Business day closed. Ask the manager to start it.</div>':''}
    ${sound&&screen!=='More'?btn('Sound off · '+esc(sound),'settings','','warn wide'):''}`
  nav.innerHTML=sub?'':['Inbox','Tables','KOT','More'].filter(k=>k!=='Inbox'||hasQR()).map(k=>
    btn(icon(k)+k+(counts[k]?'<b>'+counts[k]+'</b>':''),'nav',k,k===screen?'active':'')).join('')
  const qty=pending(current).reduce((n,l)=>n+l.quantity-l.sent_quantity,0)
  bottom.innerHTML=screen==='Menu'&&current?btn(icon('Inbox')+'View cart · '+qty+' unsent &nbsp; '+money(current.total),'cart','','wide primary'):
    screen==='Cart'&&qty&&!closed()&&current.status==='OPEN'?btn('Send KOT · '+qty+' item'+(qty===1?'':'s'),'send','','wide primary'):''
}
function draw(reset=true){
  if (!catalog) return
  const old=reset?0:main.scrollTop
  chrome()
  if (!reset&&['Tables','Menu'].includes(screen)&&document.activeElement?.tagName==='INPUT') return
  const tabs=[...main.querySelectorAll('.tabs')].map(t=>t.scrollLeft)
  main.innerHTML=({Inbox:inbox,Tables:tables,Menu:menu,Cart:cart,KOT:kot,More:more})[screen]()
  main.scrollTop=old
  main.querySelectorAll('.tabs').forEach((t,i)=>t.scrollLeft=reset?0:tabs[i]||0)
}
function line(i,actions=''){
  const extras=[i.variant,...(i.modifiers||[]).map(m=>m.name||m),i.notes].filter(Boolean).join(' · ')
  return `<div class="line"><div class="row"><strong>${esc(i.quantity)} × ${esc(i.name)}</strong>
    ${i.unit_price!=null?'<span class="amount">'+money(i.unit_price*i.quantity)+'</span>':''}</div>
    ${extras?'<p>'+esc(extras)+'</p>':''}${actions}</div>`
}
function inbox(){
  const count=requests.filter(r=>r.request_type==='ORDER').length
  return `<h1>Requests</h1><p>${count} orders · ${requests.length-count} bill requests</p>
    ${unsent().length?btn(unsent().length+(unsent().length===1?' order':' orders')+' waiting for KOT','nav','KOT','wide card'):''}
    ${[...requests].reverse().map(r=>`<section class="${r.request_type==='BILL'?'bill':'new'}">
      <div class="row"><span class="badge">${r.request_type==='BILL'?'Bill requested':'New order'}</span><small>${clock(r.created_at)}</small></div>
      <h2>${table(r)}</h2><p>${esc(r.guest_name)} · ${esc(r.guest_mobile)}</p>
      ${r.items.map(i=>line(i)).join('')}
      ${r.items.length?'<div class="line row"><small>Items subtotal</small><strong>'+money(r.items.reduce((s,i)=>s+i.unit_price*i.quantity,0))+'</strong></div>':''}
      <div class="actions">${btn('Decline','decline',r.id,'danger')}
      ${closed()?'':btn(r.request_type==='BILL'?'Acknowledge':'Accept','accept',r.id,'primary')}</div></section>`).join('')||empty('All caught up','New QR requests will appear here.')}
    <small>${esc(Waiter.status())}</small>`
}
function waiterChoice(){
  return `<label>Attended by<select required name="stewardId"><option value="">Select waiter</option>${options(waiters(),steward)}</select></label>
    ${waiters().length?'':'<p class="warn">Add an active waiter in POS Masters first.</p>'}`
}
function handleRequest(id,accept){
  const r=pick(requests,id)
  const bill=r.request_type==='BILL'
  const label=!accept?'Decline request':bill?'Acknowledge':'Accept order'
  sheet(label,`<p>${table(r)} · ${esc(r.guest_name)}</p>${!accept?reason():bill?'<p>Tell the cashier to prepare the bill.</p>':waiterChoice()+'<p>Review the cart before sending the KOT.</p>'}`,label,async f=>{
    const result=await api('/qr/requests/'+id,accept?{action:'ACCEPT',...f}:{action:'REJECT',...f})
    dismiss()
    if (accept&&!bill) {
      steward=f.stewardId
      await openCart(result.orderId,'Inbox')
    } else await refresh(true)
    toast(accept?(bill?'Bill request acknowledged':'Accepted · KOT not sent yet'):'Request declined')
  })
}

const reason=()=>'<label>Reason<textarea required name="reason" maxlength="500"></textarea></label>'
const quantity=(value=1,max=999)=>`<label>Quantity<input name="quantity" type="number" inputmode="numeric" min="1" max="${max}" required value="${value}"></label>`
const notes=(value='')=>`<label>Kitchen instructions<textarea name="notes" maxlength="2000" placeholder="Optional">${esc(value)}</textarea></label>`
const filter=(rows,value,a,all)=>`<div class="tabs">${[{name:all,id:''},...rows].map(x=>btn(esc(x.name),a,x.id,'chip'+(x.id===value?' on':''))).join('')}</div>`
const find=placeholder=>`<input id="find" aria-label="${placeholder}" placeholder="${placeholder}" type="search" value="${esc(search)}">`
const match=str=>str.toLowerCase().includes(search.trim().toLowerCase())
const at=id=>orders.filter(o=>o.table_id===id)
const zone=t=>t.section||'Dining'
function tables(){
  const groups=[...new Set(catalog.tables.map(zone))].map(name=>({id:name,name}))
  return `<h1>Tables</h1><div class="sticky">${find('Find table or section')+filter(groups,section,'zone','All sections')}</div>
    <div id="results">${tableRows()}</div>`
}
function tableRows(){
  const list=catalog.tables.filter(t=>(!section||section===zone(t))&&match(zone(t)+' '+t.name))
  return [...new Set(list.map(zone))].map(z=>`<h3>${esc(z)}</h3><div class="grid">
    ${list.filter(t=>zone(t)===z).map(t=>{
      const open=at(t.id), awaiting=open.some(o=>pending(o).length)
      const billed=open.length&&open.every(o=>o.status==='BILL_PENDING')
      return btn(`<strong>${esc(t.name)}</strong><small>${!open.length?'Available':billed?'Bill pending':awaiting?'KOT pending':'In service'}</small>`,
        'table',t.id,'table '+(billed?'locked':open.length?'busy':''))
    }).join('')}</div>`).join('')||empty('No tables found','Try another name or section.')
}
function selectTable(id){
  const open=at(id)
  if (open.length===1) return openCart(open[0].id,'Tables')
  if (open.length) return sheet('Choose order',`<label>Order<select name="id">${options(open.map(o=>({id:o.id,name:o.order_number+' · '+o.status})))}</select></label>`,'View order',f=>openCart(f.id,'Tables'))
  if (closed()) return toast('Business day is closed')
  sheet('Table '+pick(catalog.tables,id).name,waiterChoice()+`<label>Guests<input name="covers" type="number" inputmode="numeric" min="1" max="100" value="1" required></label>
    <label>Guest name<input name="customerName" maxlength="120" placeholder="Optional"></label>`,'Choose items',f=>{
      steward=f.stewardId
      details={...f,covers:+f.covers,tableId:id,serviceMode:'DINE_IN',outletId:outlet.id}
      tableId=id;current=null;previous='Tables';showMenu()
    })
}
function showMenu(){group=category=search=''; go('Menu')}
const links=(arr,primary)=>[...new Set([primary,...(Array.isArray(arr)?arr:[])].filter(Boolean))]
const groupsFor=c=>links(c.group_ids,c.group_id).map(id=>pick(catalog.groups,id)).filter(g=>g&&(!group||group===g.id))
const categories=()=>catalog.categories.filter(c=>c.available!==false&&groupsFor(c).length)
const choices=i=>links(i.category_ids,i.category_id).map(id=>pick(categories(),id)).filter(c=>c&&(!category||category===c.id))
function menu(){
  return `<div class="sticky">${find('Search dishes')+filter(catalog.groups,group,'group','All groups')+filter(categories(),category,'category','All categories')}</div>
    <div id="results">${dishes()}</div>`
}
function dishes(){
  const eligible=new Set(categories().filter(c=>!category||category===c.id).map(c=>c.id))
  return catalog.items.filter(i=>i.available&&match(i.name)&&links(i.category_ids,i.category_id).some(id=>eligible.has(id)))
    .map(i=>btn(`${i.image_id?'<img loading="lazy" alt="" src="/menu-images/ITEM/'+esc(i.id)+'?outletId='+esc(outlet.id)+'">':''}
      <span class="grow">${esc(i.name)}<small>${i.variants?.length?'From '+money(Math.min(...i.variants.map(v=>v.price))):money(i.price)}</small></span>${icon('plus')}`,
      'dish',i.id,'dish')).join('')||empty('No dishes found','Try a different category or search.')
}
function dish(id){
  const i=pick(catalog.items,id)
  const routes=choices(i).flatMap(c=>groupsFor(c).map(g=>({id:c.id+'|'+g.id,name:g.name+' · '+c.name})))
  const extras=i.modifiers||[],variants=i.variants||[]
  const option=(x,type)=>`<label class="option"><input type="${type}" name="${type==='radio'?'variant':'modifiers'}" value="${esc(x.name)}" ${type==='radio'?'required':''}>
    <span class="grow">${esc(x.name)}</span>${money(x.price)}</label>`
  sheet(i.name,`<label>Group and category<select required name="route">${options(routes)}</select></label>
    ${variants.length?'<h3>Choose a variant</h3><div class="options">'+variants.map(x=>option(x,'radio')).join('')+'</div>':''}
    ${extras.length?'<h3>Add-ons</h3><div class="options">'+extras.map(x=>option(x,'checkbox')).join('')+'</div>':''}
    ${quantity()+notes()}`,'Add to cart',async(f,data)=>{
      const [categoryId,groupId]=f.route.split('|')
      if (!current) current=await api('/orders',details)
      current=await api('/orders/'+current.id+'/items',{version:current.version,quantity:+f.quantity,variant:f.variant||'',modifiers:data.getAll('modifiers'),notes:f.notes,menuItemId:i.id,categoryId,groupId})
      dismiss();chrome();toast(i.name+' added')
      await refresh(true)
    })
}
async function openCart(id,source){
  const o=await api('/orders/'+id)
  previous=source;tableId=o.table_id;current=o
  go('Cart')
  await refresh(true)
}
function cart(){
  const o=current, editable=o.status==='OPEN'&&!closed()
  const item=i=>{
    const sent=!!i.sent_quantity
    const buttons=editable?(!sent?btn('Edit','edit',i.id,'quiet'):'')+(!sent||can('CANCEL')?btn(sent?'Void':'Remove','remove',i.id,'danger quiet'):''):''
    return line(i,`<div class="row"><span class="badge ${sent?'good':''}">${sent?'Sent':'Not sent'}</span><div>${buttons}</div></div>`)
  }
  const left=catalog.tables.filter(t=>!at(t.id).length)
  return `<h1>${table(o)}</h1>
    <p>${esc([o.order_number,o.waiter_name,o.customer_name,o.status].filter(Boolean).join(' · '))}</p>
    ${editable?btn(icon('plus')+'Add items','menu','','wide card'):''}
    <section>${o.items.filter(i=>!i.cancelled).map(item).join('')}
    <div class="line row"><strong>Order total</strong><strong>${money(o.total)}</strong></div></section>
    ${editable&&o.status==='OPEN'&&o.service_mode==='DINE_IN'&&can('TRANSFER_ITEMS')?btn('Transfer items','transfer-items','','card'):''}
    ${editable&&can('TRANSFER')&&left.length?btn('Transfer table','transfer','','card'):''}
    ${editable&&can('CANCEL')?btn('Cancel order','cancel','','danger card'):''}
    ${o.kots?.length?'<h2>Kitchen tickets</h2>'+o.kots.map(k=>ticket(k,true)).join(''):''}`
}
function afterMutation(message){
  return async ()=>{
    dismiss();toast(message)
    const latest=await api('/orders/'+current.id)
    if (!['OPEN','BILL_PENDING'].includes(latest.status)) {
      current=null;search='';go('Tables')
    } else {current=latest;draw()}
    await refresh(true)
  }
}
function transferItems(){
  const source=current
  const targets=catalog.tables.flatMap(t=>{
    const list=at(t.id)
    if(t.id===source.table_id||list.length>1||list.length&&list[0].status!=='OPEN')return []
    return [{id:t.id,name:[zone(t),t.name,list[0]?.order_number||'Available'].join(' / '),order:list[0]}]
  })
  const lines=source.items.filter(i=>!i.cancelled&&i.quantity>0)
  sheet('Transfer items from '+source.table_name,`
    <label>Destination table<select name="tableId" required><option value="">${targets.length?'Choose table':'No eligible tables'}</option>${options(targets)}</select></label>
    <p>Sent items keep their KOT. Send unsent items at the new table.</p>
    <label>Find items<input id="moveSearch" type="search" placeholder="Item, variant or note"></label>
    <div id="moveList">${lines.map((i,n)=>line(i,`<div class="row">
      <small>${i.sent_quantity?'Sent':'Unsent'}${i.non_chargeable?' / NC':''}</small>
      <button type="button" data-step="-1" aria-label="Decrease quantity">-</button>
      <input type="number" aria-label="Move ${esc(i.name)}" min="0" max="${i.quantity}" inputmode="numeric" style="width:68px" name="qty${n}" placeholder="0">
      <button type="button" data-step="1" aria-label="Increase quantity">+</button></div>`)).join('')}</div>
    <p id="moveCount" role="status">0 selected</p>
    ${can('PRINT')&&lines.some(i=>i.sent_quantity)?'<label class="row"><input style="width:auto" type="checkbox" name="printSlip">Print transfer slip for sent items</label>':''}
    ${reason()}`,'Transfer selected items',async f=>{
      const target=pick(targets,f.tableId)
      const items=lines.map((i,n)=>({itemId:i.id,quantity:Number(f['qty'+n])})).filter(i=>i.quantity>0)
      if(!target||!items.length)throw Error('Choose items and a destination table.')
      if(f.reason.trim().length<3)throw Error('Use at least three characters for the reason.')
      current=await api('/orders/'+source.id+'/transfer-items',{version:source.version,tableId:target.id,
        destinationOrderId:target.order?.id,destinationVersion:target.order?.version,items,reason:f.reason.trim(),
        printSlip:!!f.printSlip&&items.some(i=>pick(lines,i.itemId).sent_quantity>0)})
      tableId=current.table_id
      await afterMutation('Items transferred')()
    })
  const list=$('#moveList')
  const count=()=>$('#moveCount').textContent=Array.from(list.querySelectorAll('input')).reduce((n,i)=>n+Number(i.value),0)+' selected'
  list.oninput=count
  list.onclick=e=>{
    if(!e.target.dataset.step)return
    const input=e.target.parentNode.querySelector('input')
    input.value=Math.min(Number(input.max),Math.max(0,Number(input.value)+Number(e.target.dataset.step)))
    count()
  }
  $('#moveSearch').oninput=e=>Array.from(list.children).forEach(row=>{
    row.style.display=row.textContent.toLowerCase().includes(e.target.value.trim().toLowerCase())?'':'none'
  })
}
function change(a,id){
  const order='/orders/'+current.id,version=current.version
  const item=pick(current.items,id)
  const mutate=(label,fields,path,body,verb='POST')=>sheet(label,fields,'Confirm',async f=>{
    await api(path,body(f),verb)
    await afterMutation('Order updated')()
  })
  if (a==='edit') return mutate(item.name,quantity(item.quantity)+notes(item.notes),order+'/items/'+id,f=>({version,quantity:+f.quantity,notes:f.notes}),'PATCH')
  if (a==='remove') return mutate('Remove '+item.name,quantity(item.quantity,item.quantity)+reason(),order+'/items/'+id+'/cancel',f=>({version,quantity:+f.quantity,reason:f.reason}))
  if (a==='transfer-items') return transferItems()
  if (a==='transfer') return mutate('Transfer table',`<label>Move to<select name="tableId" required><option value="">Choose table</option>${options(catalog.tables.filter(t=>!at(t.id).length).map(t=>({...t,name:zone(t)+' · '+t.name})))}</select></label>`+reason(),order+'/transfer',f=>({version,...f}))
  if (a==='cancel') return mutate('Cancel order',reason(),order+'/cancel',f=>({version,...f}))
  if (a==='reprint'||a==='void') return mutate(a==='reprint'?'Reprint KOT':'Cancel KOT',reason(),'/kots/'+id+(a==='void'?'/cancel':'/reprint'),f=>f)
  const nc=(catalog.ncDepartments||[]).filter(d=>d.active)
  sheet('Send to kitchen',`<p>${table(current)}</p>${pending(current).map(i=>line({...i,quantity:i.quantity-i.sent_quantity})).join('')}
    ${nc.length?'<label>Ticket type<select name="ncDepartmentId"><option value="">Regular KOT</option>'+options(nc.map(d=>({...d,name:'NC · '+d.name})))+'</select></label><label hidden id="ncReason">NC reason<input name="ncReason" maxlength="500"></label>':''}`,'Confirm KOT',async f=>{
      await api(order+'/send',{version,...(f.ncDepartmentId?f:{})})
      await afterMutation('KOT saved · check print status below')()
    })
}
function ticket(k,full){
  const print=pick(tickets,k.id)?.printing
  const cancelled=k.status==='CANCELLED'
  return `<section><div class="row"><strong>${esc(k.number||k.kot_number)}</strong><span class="badge">${esc(k.status)}</span></div>
    <p>${table(k)} · ${clock(k.created_at)}</p>
    ${can('PRINT_JOBS')?'<p>Print · '+esc(print||'Check POS queue')+'</p>':''}
    ${full?(k.items||[]).map(i=>line(i)).join('')+
      (!cancelled&&!closed()?'<div class="actions">'+(can(k.nc_department_id?'REPRINT_NC_KOT':'REPRINT_KOT')?btn(k.shared_ticket?'Reprint original KOT':'Reprint','reprint',k.id):'')+
      (!k.shared_ticket&&can('CANCEL')?btn('Cancel KOT','void',k.id,'danger'):'')+'</div>':''):btn('View order','view',k.order_id,'wide')}</section>`
}
function kot(){
  return `<h1>Kitchen tickets</h1><p>Unsent items on open orders</p>
    ${unsent().map(o=>btn(table(o)+' · '+pending(o).length+' lines','view',o.id,'wide card')).join('')||'<section>All items sent</section>'}
    <h2>Active orders</h2>${tickets.map(k=>ticket(k,false)).join('')||empty('No tickets yet','Sent KOTs for active orders appear here.')}`
}
function more(){
  const issue=hasQR()&&Waiter.soundIssue()
  return `<h1>Shift</h1><section><h2>${esc(auth.user.name)}</h2>
    <p>${esc(auth.user.role)} · ${esc(outlet.name)}</p>
    <small>Business date · ${esc(day.business_date)}</small></section>
    <section><h2>Order alerts</h2><p>${hasQR()?esc(Waiter.status()):'QR requests are disabled or unavailable for this login.'}</p>
    ${hasQR()?`<div class="alert-check">
      ${issue?`<p class="warn" role="alert"><strong>Sound off</strong><br>${esc(issue)}</p>`:
        '<p>Order chime · every 2 seconds</p>'}
      <div class="actions">
        ${issue?btn('Fix sound','settings','','primary'):btn('Test ring','test-ring','','primary')+btn('Sound settings','settings')}
        ${btn('Reconnect','listen','','quiet')}
      </div></div>`:''}</section>
    <div class="stack">${auth.outlets.length>1?btn('Switch outlet','switch'):''}${btn('Sign out','logout','','danger')}</div>`
}

async function navigate(next){
  current=details=null;search='';section=''
  go(next)
  await refresh(true)
}
function back(){
  if (dialog.open) { dismiss();refresh() }
  else if (screen==='Menu'&&current&&current.status!=='DRAFT') return openCart(current.id,previous)
  else if (screen==='Menu'||screen==='Cart') return navigate(previous)
  else if (screen!==(hasQR()?'Inbox':'Tables')) return navigate(hasQR()?'Inbox':'Tables')
  else return false
  return true
}
async function action(a,id){
  switch(a){
    case 'refresh': return refresh(true)
    case 'choose': return selectOutlet(id)
    case 'switch': return sheet('Switch outlet',`<label>Listen at<select name="id">${options(auth.outlets.map(o=>({...o,name:[o.branch_name,o.name].filter(Boolean).join(' · ')})),outlet.id)}</select></label>`,'Switch',f=>selectOutlet(f.id))
    case 'nav': return navigate(id)
    case 'back': return back()
    case 'dismiss': return dismiss()
    case 'settings': return Waiter.settings()
    case 'test-ring': return Waiter.testRing()
    case 'listen': Waiter.monitor(outlet.id); return refresh(true)
    case 'logout': return sheet('Sign out?','<p>Order alerts on this phone will stop.</p>','Sign out',()=>signout())
    case 'accept': case 'decline': return handleRequest(id,a==='accept')
    case 'table': return selectTable(id)
    case 'menu': return showMenu()
    case 'zone': section=id; break
    case 'group': group=id;category='';break
    case 'category': category=id;break
    case 'dish': return dish(id)
    case 'cart': return openCart(current.id,previous)
    case 'view': return openCart(id,'KOT')
    default: return change(a,id)
  }
  draw(false);main.scrollTop=0
}
document.addEventListener('click',e=>{
  lastActivity=Date.now()
  const button=e.target.closest('button[data-a]')
  if(button) work(()=>action(button.dataset.a,button.dataset.id))
})
document.addEventListener('input',e=>{
  lastActivity=Date.now()
  if (e.target.id==='find') {
    search=e.target.value
    $('#results').innerHTML=screen==='Menu'?dishes():tableRows()
    main.scrollTop=0
  } else if(e.target.name==='ncDepartmentId'){
    $('#ncReason').hidden=!e.target.value
    $('#ncReason input').required=!!e.target.value
  }
})
document.addEventListener('submit',e=>{
  e.preventDefault()
  lastActivity=Date.now()
  const data=new FormData(e.target),fields=Object.fromEntries(data)
  if ('reason' in fields&&!fields.reason.trim()) { $('#formError').textContent='Enter a reason';return }
  work(async()=>{
    if(e.target.id==='login') await enter(await api('/auth/login',fields))
    else if(modal) await modal(fields,data)
  })
})
document.addEventListener('error',e=>{if (e.target.tagName==='IMG') e.target.hidden=true},true)
dialog.addEventListener('cancel',e=>{e.preventDefault();if(!locked)dismiss()})
window.goBack=()=>{if(locked)return true;const r=back();if(r?.then)work(()=>r);return r!==false}
window.requestsPage=()=>{if(outlet&&hasQR()&&!locked&&!dialog.open)work(()=>navigate('Inbox'))}
window.resumeApp=()=>{
  if(outlet&&catalog&&!dialog.open) {
    chrome()
    if(screen==='More') draw(false)
  }
  return refresh()
}
setInterval(()=>refresh(),5000)
async function boot(){
  if(!Waiter.session())return renderLogin()
  try {await enter(await api('/auth/me'))}
  catch(e){
    if(e.code===401)return renderLogin(e.message)
    main.innerHTML=empty('Connecting to POS',esc(e.message))
    setTimeout(boot,5000)
  }
}
boot()
