"use client";

import {useRouter} from "next/navigation";
import {useEffect} from "react";

export function RefreshOnNoticeExpiry({expiry}:{expiry:string|null}){
  const router=useRouter();
  useEffect(()=>{
    if(!expiry)return;
    const id=window.setTimeout(()=>router.refresh(),Math.max(0,Date.parse(expiry)-Date.now())+250);
    return ()=>window.clearTimeout(id);
  },[expiry,router]);
  return null;
}
