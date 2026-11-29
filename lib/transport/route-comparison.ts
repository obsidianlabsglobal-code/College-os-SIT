export type RouteScenario={distanceKm:number;costPerKm:number;otherCost:number;seats:number;permitted:number};
export function compareRoutePlans(riders:number,trips:number,current:RouteScenario,alternative:RouteScenario){
  if(!Number.isInteger(riders)||riders<0||riders>600||!Number.isInteger(trips)||trips<1||trips>365)return null;
  const summarize=(p:RouteScenario)=>{
    if(![p.distanceKm,p.costPerKm,p.otherCost].every(x=>Number.isFinite(x)&&x>=0&&x<=100_000)||
      p.distanceKm<0.1||!Number.isInteger(p.seats)||p.seats<1||p.seats>250||
      !Number.isInteger(p.permitted)||p.permitted<p.seats||p.permitted>300)return null;
    const cost=Math.round((p.distanceKm*p.costPerKm+p.otherCost)*100)*trips;
    return {cost,additionalLegalSpace:p.permitted-riders,seatShortfall:Math.max(0,riders-p.seats),withinCapacity:riders<=p.permitted};
  };
  const a=summarize(current),b=summarize(alternative);
  return a&&b?{current:a,alternative:b,costDifference:b.cost-a.cost}:null;
}
