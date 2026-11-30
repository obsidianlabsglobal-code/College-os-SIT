"use client";

import {useRouter} from "next/navigation";
import {useEffect,useState,type ReactNode} from "react";
import {expiredDisruptionCopy} from "../../lib/transport/expired-notice";

export function useNoticeExpired(expiry:string|null){
  const [expired,setExpired]=useState<string|null>(null);
  useEffect(()=>{
    if(!expiry)return;
    const id=window.setTimeout(()=>setExpired(expiry),Math.max(0,Date.parse(expiry)-Date.now()));
    return ()=>window.clearTimeout(id);
  },[expiry]);
  return expiry!==null&&expired===expiry;
}

export function NoticeFreshness({expiry,locale,children}:{expiry:string|null;locale?:"en"|"kn";children:ReactNode}){
  const expired=useNoticeExpired(expiry);
  return expired?(locale?<p lang={locale} role="status">{expiredDisruptionCopy(locale)}</p>:null):children;
}

export function RefreshNoticesOnReconnect({expiries}:{expiries:number[]}){
  const router=useRouter();
  useEffect(()=>{
    if(!expiries.length)return;
    let offlineSince=navigator.onLine?null:Date.now();
    const offline=()=>{offlineSince??=Date.now();};
    const online=()=>{
      const now=Date.now(),since=offlineSince;
      offlineSince=null;
      // Used only when there is no BusTimeline poll to coordinate the refresh.
      if(since!==null&&expiries.some(at=>since<=at&&at<=now))router.refresh();
    };
    window.addEventListener("offline",offline);
    window.addEventListener("online",online);
    return ()=>{
      window.removeEventListener("offline",offline);
      window.removeEventListener("online",online);
    };
  },[expiries,router]);
  return null;
}
