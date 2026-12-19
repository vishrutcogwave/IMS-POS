import { useEffect } from 'react';
import { api } from './api';
import { useLoad } from './ui';

export function useInventoryDay(branch: string) {
  const state=useLoad(()=>branch?api.businessDay(branch):Promise.resolve(undefined),[branch]);
  const {reload}=state;
  useEffect(()=>{
    if(!branch) return;
    const refresh=()=>{if(!document.hidden) reload();};
    const timer=setInterval(refresh,30000);
    window.addEventListener('business-day',reload);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{clearInterval(timer);window.removeEventListener('business-day',reload);document.removeEventListener('visibilitychange',refresh);};
  },[branch,reload]);
  return {...state,day:state.data?.branch_id===branch?state.data:undefined};
}
