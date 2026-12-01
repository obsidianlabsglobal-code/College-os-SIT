import type {TransportRoute} from "../../lib/transport/catalog";
import {mapHeight,mapWidth} from "../../lib/transport/map-layout";
import type {StopGeometry} from "../../lib/transport/route-geometry";
import styles from "./route-geometry.module.css";

/** The numbered map and ordered text refer to the same saved route revision, not the bus position. */
export function RouteGeometry({route,geometry}:{route:TransportRoute;geometry?:StopGeometry}){
  if(!geometry||geometry.revision!==route.published_revision||geometry.points.length!==route.stops.length||
    geometry.points.length<2||!route.stops.every((stop,index)=>stop.id===geometry.ids[index]))return null;
  const positions=geometry.points;
  return <figure className={styles.figure}>
    <svg className={styles.map} viewBox={`0 0 ${mapWidth} ${mapHeight}`} aria-hidden="true" focusable="false">
      <polyline className={styles.route} points={positions.map(p=>p.join(",")).join(" ")} />
      {positions.map(([x,y],index)=><g key={route.stops[index].id} transform={`translate(${x},${y})`}>
        <circle r="10" className={styles.pin}/><text className={styles.number} textAnchor="middle" dy="0.34em">{index+1}</text>
      </g>)}
    </svg>
    <figcaption>Published stop map. Straight lines show stop order, not road directions or a live bus location. The ordered stop list below is the text equivalent.</figcaption>
  </figure>;
}
