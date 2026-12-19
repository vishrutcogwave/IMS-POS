import {useEffect,useState,type ReactNode} from 'react';
import {api} from './api';
import {Button,Field,Modal,LoadError,Loading,useAction,useLoad,useWorkspace,BusinessDate,type Page} from './ui';

type History={business_date:string;opened_at:string;opened_by:string;closed_at?:string;closed_by?:string;mail_state?:string};
export type Day={
  branch_id:string;name:string;managed:boolean;active:boolean;closing_time:string;business_date:string;next_date:string;
  deadline?:string;may_start:boolean;recipient?:string;email_configured?:boolean;email_enabled?:boolean;history?:History[];
  summary?:Record<string,number>;balances?:string;
};
const stamp=(value:string)=>new Date(value).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'});
const changed=()=>window.dispatchEvent(new Event('business-day'));

export function DayShell({page,children}:{page:Page;children:ReactNode}){
  const {branchId,can}=useWorkspace();
  const branch=branchId==='ALL'?'':branchId;
  const {data,reload,error}=useLoad(()=>branch?api.businessDay(branch):Promise.resolve(undefined),[branch]);
  const [show,setShow]=useState(false);
  useEffect(()=>{
    setShow(false);
    const tick=()=>{if(!document.hidden)reload();};
    const timer=setInterval(tick,30000);
    document.addEventListener('visibilitychange',tick);
    window.addEventListener('business-day',reload);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',tick);window.removeEventListener('business-day',reload);};
  },[branch,reload]);
  const managed=branch && data?.managed && data.branch_id===branch ? data : undefined;
  const minutes=managed?.deadline?Math.ceil((Date.parse(managed.deadline)-Date.now())/60000):0;
  const open=managed?.active&&minutes>0;
  const blocked=managed&&!open&&['floor','pos','open-bill','kitchen','qr-requests'].includes(page);
  const warning=[5,15,30].find(v=>minutes<=v);
  return <BusinessDate.Provider value={managed?.business_date}>
    {managed&&<div className={open&&!warning?'notice info':'notice warning'} role="status" style={{flexWrap:'wrap',overflowWrap:'anywhere'}}>
      <strong>{open?'Business day open':'Business day closed'} · {managed.business_date}</strong>{' '}
      {open?(warning?'Closing in '+minutes+' min':'Closes '+stamp(managed.deadline!)+' IST'):'Start the next day to post transactions.'}{' '}
      {(can('DAY_START')||can('DAY_CLOSE'))&&<Button className="subtle" onClick={()=>setShow(true)}>Manage day</Button>}
      {error&&<button onClick={reload}>Retry status</button>}
    </div>}
    {managed&&show&&<Modal title={managed.name+' · Business day'} onClose={()=>setShow(false)}>
      <DayPanel branch={branch} onDone={()=>setShow(false)}/>
    </Modal>}
    {!blocked&&children}
  </BusinessDate.Provider>;
}

export function DaySettings({branches}:{branches:{id:string;name:string}[]}){
  const {branchId}=useWorkspace();
  const [id,select]=useState(branches.find(b=>b.id===branchId)?.id||branches[0]?.id);
  return <section className="card inventory-form">
    <Field label="Business day branch"><select value={id} onChange={e=>select(e.target.value)}>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
    {id&&<DayPanel key={id} branch={id} settings/>}
  </section>;
}

function DayPanel({branch,settings,onDone}:{branch:string;settings?:boolean;onDone?:()=>void}){
  const {can}=useWorkspace();
  const {data:d,error,reload,setData}=useLoad(()=>api.businessDay(branch,true),[branch]);
  const [enabled,setEnabled]=useState<boolean>();
  const [time,setTime]=useState<string>();
  const [email,setEmail]=useState<string>();
  const [send,setSend]=useState<boolean>();
  const action=useAction(reload);
  const pending=d?.history?.some(h=>h.mail_state==='PENDING'||h.mail_state==='SENDING');
  useEffect(()=>{
    if(!pending)return;
    const timer=setInterval(reload,10000);
    return ()=>clearInterval(timer);
  },[pending,reload]);
  if(error)return <LoadError error={error} retry={reload}/>;
  if(!d)return <Loading/>;
  const day=d;
  const managed=enabled??day.managed;
  const recipients=(email??day.recipient??'').trim();
  const mailOn=send??day.email_enabled??false;
  const saved=recipients===(day.recipient??'') && mailOn===!!day.email_enabled && managed===day.managed;
  async function retry(date:string){
    if(!window.confirm('Retry the closing reports for '+date+' to the saved recipients?'))return;
    const result=await action.run(()=>api.changeDay({branchId:branch,action:'RETRY',date}),'Retry requested.');
    if(result)setData(result);
  }
  async function apply(kind:'START'|'CLOSE'|'SETTINGS'){
    const date=kind==='START'?day.next_date:day.business_date;
    const prompt=kind==='SETTINGS'?(managed?'Enable manual opening for this branch? Operations require an open day.':'Use calendar days and allow transactions without opening a day?'):
      (kind==='START'?'Start ':'Close ')+day.name+' for '+date+'? '+(kind==='CLOSE'?'Running orders and unpaid bills will remain pending.':'Check the date before continuing.');
    if(!window.confirm(prompt))return;
    const result=await action.run(()=>api.changeDay({branchId:branch,action:kind,date,...(kind==='SETTINGS'?{managed,closingTime:time??day.closing_time,recipient:recipients,emailEnabled:mailOn}:{})}),'Business day updated.');
    if(result){setEmail(undefined);setSend(undefined);setData(result);changed();onDone?.();}
  }
  return <div style={{display:'grid',gap:'1rem',minWidth:0}}>
    {settings&&<form onSubmit={e=>{e.preventDefault();void apply('SETTINGS');}}>
      <h2>Business day settings</h2>
      <label><input type="checkbox" checked={managed} disabled={day.active} onChange={e=>setEnabled(e.target.checked)}/> Require manual day opening</label>
      <p>Enabling pauses transactions until you start a day. Close early or let the system close automatically the following morning. Close the active day before changing the schedule.</p>
      <Field label="Automatic closing time (IST)"><input type="time" required disabled={day.active} value={time??day.closing_time} onChange={e=>setTime(e.target.value)}/></Field>
      <fieldset style={{minWidth:0,display:'grid',gap:12,marginBlock:16}}>
        <legend>Closing reports</legend>
        <label><input type="checkbox" checked={mailOn} disabled={!managed} onChange={e=>setSend(e.target.checked)}/> Send closing reports by email</label>
        <p>Each manual or automatic close sends one email with the Cash Sheet and Stock Report in Excel. Enable manual day opening to use closing reports.</p>
        <Field label="Recipient emails" hint="Separate up to five addresses with commas. Save before testing."><input type="email" multiple required={managed&&mailOn} maxLength={1280} value={email??day.recipient??''} onChange={e=>setEmail(e.target.value)}/></Field>
        {!day.email_configured&&<p>Server email is not configured.</p>}
        <Button type="button" className="secondary" disabled={action.busy||!day.email_configured||!saved||!recipients} onClick={()=>{
          if(window.confirm('Send a test message to '+recipients+'?'))void action.run(()=>api.testClosingEmail(branch),'Mail server accepted the test. Check the inbox and spam folder.');
        }}>Send test email</Button>
      </fieldset>
      <Button type="submit" disabled={action.busy}>Save business day settings</Button>
    </form>}
    {day.managed&&<>
      <strong>{day.active?'Open · '+day.business_date+' · Closes '+stamp(day.deadline!)+' IST':'Closed · Next date '+day.next_date}</strong>
      {day.summary&&<div className="inventory-form-grid">{Object.entries(day.summary).map(([k,v])=><div key={k}>{k.replaceAll('_',' ')} <strong>{v}</strong></div>)}</div>}
      {day.balances&&<details><summary>Review inventory balances</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{day.balances}</pre></details>}
      {day.active&&can('DAY_CLOSE')&&<Button disabled={action.busy} onClick={()=>void apply('CLOSE')}>Close business day</Button>}
      {!day.active&&can('DAY_START')&&day.may_start&&<Button disabled={action.busy} onClick={()=>void apply('START')}>Start business day</Button>}
      {!day.active&&!day.may_start&&<p>Wait until the next calendar date before advancing again.</p>}
    </>}
    {action.feedback}
    <Button className="subtle" onClick={reload}>Refresh day status</Button>
    {day.history?.map(h=><div key={h.business_date}><strong>{h.business_date}</strong><p>Opened by {h.opened_by} · {stamp(h.opened_at)}</p>
      {h.closed_at&&<p>Closed by {h.closed_by} · {stamp(h.closed_at)} · Email <strong style={{color:h.mail_state==='FAILED'?'#a32222':h.mail_state==='SENT'?'#146643':'inherit'}}>{h.mail_state}</strong></p>}
      {settings&&h.mail_state==='FAILED'&&<Button disabled={action.busy||!saved||!day.email_configured||!day.email_enabled} onClick={()=>void retry(h.business_date)}>Retry email</Button>}
    </div>)}
  </div>;
}
