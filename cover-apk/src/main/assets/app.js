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
function renderLogin(message=''){
  dialog.close()
  dialog.innerHTML=''
  draft=attempt=null
  historyRows=[]
  currentPass=auth=outlet=null
  topbar.innerHTML=bottom.innerHTML=nav.innerHTML=''
  main.innerHTML=`<div class="login"><div class="brand">${icon('Inbox')}</div>
    <h1>POS Cover</h1><p>Guest passes &amp; advance payments</p>
    <section><form id="login">
    <label>Property ID<input required autocomplete="organization" name="tenantSlug" autocapitalize="none"></label>
    <label>Staff email<input type="email" required autocomplete="username" name="email"></label>
    <label>Password<input type="password" required autocomplete="current-password" name="password"></label>
    <p class="warn" id="formError">${esc(message)}</p>
    <button class="primary wide">Sign in</button></form></section></div>`
}

let auth, outlet, seq=0, busy=false, screen='', draft, attempt, historyRows=[]
const calls=new Map()
window.reply=(id,status,raw)=>{
  const task=calls.get(id)
  if(!task) return
  calls.delete(id)
  if(status!==200) return task.reject(Object.assign(new Error(raw||'Please try again.'),{status}))
  try { task.resolve(raw?JSON.parse(raw):null) } catch { task.reject(new Error('Invalid response. Retry the same request.')) }
}
const nonce=()=>Cover.nonce ? Cover.nonce() : crypto.randomUUID()
function api(path,body,key=nonce()){
  return new Promise((resolve,reject)=>{
    const id=++seq
    calls.set(id,{resolve,reject})
    Cover.request(id,body?'POST':'GET',path,JSON.stringify(body||{}),key)
  })
}
async function run(fn){
  if(busy)return
  busy=true
  document.body.setAttribute('aria-busy','true')
  try {await fn()} catch(e){
    if(e.status===403 && auth) return signout(e.message)
    if(e.status===401){ Cover.logout(); renderLogin('Please sign in again.') }
    const error=$('#formError')
    if(error){error.textContent=e.message;error.scrollIntoView({block:'center'})}
  }finally{busy=false;document.body.removeAttribute('aria-busy')}
}
async function signout(message=''){
  try {await api('/auth/logout',{})} catch {}
  Cover.logout()
  draft=attempt=null
  historyRows=[]
  renderLogin(message)
}
async function enter(session){
  auth=session
  if(!auth.tenant.cover_charges_enabled) return signout('Cover charges are disabled. Contact the owner.')
  if(!auth.user.permissions.includes('BILL')||!auth.outlets.length) return signout('Ask the owner for billing and outlet access.')
  outlet=pick(auth.outlets,Cover.outlet())||auth.outlets[0]
  if(auth.outlets.length>1&&!Cover.outlet()) return show('More')
  Cover.select(outlet.id)
  show('Issue')
}
function show(tab){
  currentPass=null
  screen=tab
  main.scrollTop=0
  topbar.innerHTML='<div class="row"><div class="grow"><div class="eyebrow">POS Cover</div><strong>'+esc(outlet.name)+'</strong></div>'+(tab==='History'?btn(icon('refresh'),'refresh'):'')+'</div>'
  nav.innerHTML=['Issue','History','More'].map((x,i)=>btn(icon(['plus','KOT','More'][i])+x,x,'',tab===x?'active':'')).join('')
  bottom.innerHTML=''
  if(tab==='More'){
    main.innerHTML='<h1>More</h1><section><h2>'+esc(auth.user.name)+'</h2><p>'+esc(auth.tenant.name)+'</p><label>Outlet<select id="outlet">'+options(auth.outlets,outlet.id)+'</select></label>'+btn('Sign out','logout','','wide danger')+'</section><p class="warn" id="formError"></p>'
    return
  }
  if(tab==='History'){
    main.innerHTML='<h1>Pass history</h1><p>Latest 200 passes at this outlet</p><input type="search" aria-label="Search passes" placeholder="Guest or pass code"><p class="warn" id="formError"></p><div id="passes"></div>'
    return api('/cover-passes?outletId='+outlet.id).then(rows=>{historyRows=rows;filter()})
  }
  main.innerHTML='<h1>Issue cover pass</h1><p>Record an advance collected from a guest.</p><section><form id="issue">'+
    '<label>Guest name<input name="customerName" maxlength="128" required></label>'+
    '<label>Mobile<input type="tel" name="mobile" maxlength="32" required></label>'+
    '<label>Email (optional)<input type="email" name="email" maxlength="128"></label>'+
    '<label>Amount (₹)<input type="number" inputmode="decimal" name="amount" step="0.01" min="0.01" max="9999999999.99" required></label>'+
    '<label>Payment method<select name="paymentMethod" required>'+outlet.payment_methods.map(m=>'<option value="'+esc(m)+'">'+esc(outlet.payment_method_labels?.[m]||m)+'</option>').join('')+'</select></label>'+
    '<label>Expires (optional, local time)<input type="datetime-local" name="expiresAt"></label>'+
    '<p class="warn" id="formError"></p><button class="primary wide">Review payment</button></form></section>'
}
let currentPass
function passView(pass,issued=false){
  currentPass=pass
  screen='Pass'
  main.scrollTop=0
  const valid=pass.status==='ACTIVE' && (!pass.expires_at || Date.parse(pass.expires_at)>Date.now())
  const qr=valid && Cover.qr?.(pass.pass_code)
  const state=pass.email_status||'NONE'
  const email=state==='NONE'?'':'<p role="status">Email · '+esc(state)+'</p>'+
    (['SENT','FAILED'].includes(state)&&valid?btn('Resend email','resend'):'')
  main.innerHTML='<section class="digital-pass"><span class="badge '+(valid?'good':'')+'">'+
    (issued?'Pass issued':valid?'Active':pass.status==='ACTIVE'?'Expired':esc(pass.status))+'</span>'+
    '<h2>'+esc(pass.customer_name)+'</h2><h1>'+money(pass.remaining_amount)+'</h1>'+
    '<p>Balance of '+money(pass.initial_amount)+' · '+esc(pass.payment_method)+'</p>'+
    (qr?'<img src="data:image/png;base64,'+qr+'" alt="Cover pass QR">':'')+
    '<strong class="pass-code">'+esc(pass.pass_code)+'</strong>'+
    '<p>'+(pass.expires_at?'Expires '+esc(new Date(pass.expires_at).toLocaleString('en-IN')):'No expiry')+'</p>'+
    (qr?'<div class="actions">'+btn('Share','share')+btn('Download','download')+'</div><small>Share only with the guest. This code can be redeemed.</small>':'')+
    email+btn('Refresh pass','refreshPass')+'<p class="warn" id="formError"></p>'+
    btn('Issue another','Issue','','primary wide')+'</section>'
}
function filter(){
  const query=$('input[type=search]').value.trim().toLowerCase()
  $('#passes').innerHTML=historyRows.filter(p=>(p.customer_name+' '+p.pass_code).toLowerCase().includes(query)).map(p=>{
    const state=p.status==='ACTIVE'&&p.expires_at&&Date.parse(p.expires_at)<=Date.now()?'EXPIRED':p.status
    return '<section><div class="row"><strong>'+esc(p.customer_name)+'</strong><span class="badge '+(state==='ACTIVE'?'good':'')+'">'+esc(state)+'</span></div><p class="pass-code">'+esc(p.pass_code)+'</p><strong>'+money(p.remaining_amount)+'</strong> of '+money(p.initial_amount)+' · '+esc(p.payment_method)+'<br><small>'+esc(new Date(p.created_at).toLocaleString('en-IN'))+'</small>'+btn('View pass','view',p.id,'wide')+'</section>'
  }).join('')||empty('No passes found','Check the outlet or search term.')
}
document.addEventListener('submit',event=>{
  event.preventDefault()
  const form=event.target
  run(async()=>{
    const data=Object.fromEntries(new FormData(form))
    if(form.id==='login'){
      data.tenantSlug=data.tenantSlug.trim()
      data.email=data.email.trim()
      return enter(await api('/auth/login',data))
    }
    data.customerName=data.customerName.trim()
    data.mobile=data.mobile.trim()
    if(!data.mobile||!data.customerName)throw new Error('Enter guest name and mobile.')
    data.amount=Number(data.amount)
    data.outletId=outlet.id
    data.expiresAt=data.expiresAt?new Date(data.expiresAt).toISOString():null
    if(data.expiresAt&&Date.parse(data.expiresAt)<=Date.now())throw new Error('Choose a future expiry.')
    if(JSON.stringify(draft)!==JSON.stringify(data)) attempt=nonce()
    draft=data
    dialog.innerHTML='<h2>Confirm collection</h2><p>'+esc(outlet.name)+'</p><h1>'+money(data.amount)+' · '+esc(data.paymentMethod)+'</h1><p>'+esc(data.customerName)+' · '+esc(data.mobile)+'</p>'+(data.email?'<p>Email QR to '+esc(data.email)+'</p>':'')+'<p>'+(data.expiresAt?'Expires '+esc(new Date(data.expiresAt).toLocaleString()):'No expiry')+'</p><p id="formError" class="warn"></p><div class="actions">'+btn('Back','dismiss')+btn('Issue pass','confirm','','primary')+'</div>'
    form.querySelector('.warn').removeAttribute('id')
    dialog.showModal()
  })
})
function dismiss(){
  dialog.close()
  dialog.innerHTML=''
  $('#issue .warn').id='formError'
}
dialog.addEventListener('cancel',e=>{e.preventDefault();if(!busy)dismiss()})
document.addEventListener('input',e=>{if(e.target.type==='search')filter()})
document.addEventListener('change',e=>{
  if(e.target.id==='outlet'&&!busy){
    outlet=pick(auth.outlets,e.target.value)
    Cover.select(outlet.id)
    historyRows=[]
    show('Issue')
  }
})
document.addEventListener('click',e=>{
  const action=e.target.closest('[data-a]')?.dataset.a
  if(!action)return
  run(async()=>{
    if(action==='view')return passView(pick(historyRows,e.target.closest('[data-a]').dataset.id))
    if(action==='refreshPass'){
      const rows=await api('/cover-passes?outletId='+outlet.id)
      const updated=pick(rows,currentPass.id)
      if(!updated)throw new Error('Pass no longer in recent history.')
      return passView(updated)
    }
    if(action==='share'||action==='download')return Cover.exportPass(currentPass.pass_code,action==='share')
    if(action==='resend'){
      const result=await api('/cover-passes/'+currentPass.id+'/resend',{outletId:outlet.id})
      return passView({...currentPass,...result})
    }
    if(action==='logout')return signout()
    if(action==='dismiss')return dismiss()
    if(action==='confirm'){
      if(!draft||!attempt)return
      const pass=await api('/cover-passes',draft,attempt)
      dismiss()
      draft=attempt=null
      return passView(pass,true)
    }
    if(action==='refresh')return screen==='History'?show('History'):enter(await api('/auth/me'))
    return show(action)
  })
})
window.goBack=()=>{
  if(busy)return true
  if(dialog.open){dismiss();return true}
  if(auth&&screen!=='Issue'){show('Issue');return true}
  return false
}
renderLogin()
if(Cover.session())run(async()=>enter(await api('/auth/me')))
