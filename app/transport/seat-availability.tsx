import {useEffect,useState} from "react";
import {estimatedAvailableSeats,remainingSeatEstimateMs} from "../../lib/transport/seat-availability";
import type {StudentTimeline} from "../../lib/transport/student-timeline";
import styles from "./timeline.module.css";
import {Meter} from "../experience/design-charts";

export function SeatAvailability({data,unavailable}:{data:StudentTimeline;unavailable:boolean}){
  const [expired,setExpired]=useState<string|null>(null);
  const seats=unavailable?null:estimatedAvailableSeats(data);
  const key=seats===null?null:`${data.estimatedAt}:${data.occupancy?.at}:${seats}`;
  const remaining=data.occupancy?remainingSeatEstimateMs(data.estimatedAt,data.occupancy.at):null;

  // Expire independently of requests: a poll can hang without marking the view offline.
  useEffect(()=>{
    if(key===null||remaining===null)return;
    const timer=window.setTimeout(()=>setExpired(key),remaining+1);
    return ()=>window.clearTimeout(timer);
  },[key,remaining]);

  return <p className={styles.muted}>{seats===null||expired===key?"Available seats are unknown."
    :seats===0?"No spare seats can be estimated from the last staff count."
    :<>Estimated spare seats: {seats}, if every counted rider is seated. Not a reservation.</>}
    {seats!==null&&expired!==key&&data.seats&&data.occupancy&&<Meter value={data.occupancy.count} max={Math.max(data.seats,data.occupancy.count)} target={data.seats} family="sky" label={`${data.occupancy.count} counted of ${data.seats} seats`}/>}</p>;
}
