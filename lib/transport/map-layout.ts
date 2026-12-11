const unit=256;
type Coordinate={lat:number;lon:number};
function world(p:Coordinate,z:number):[number,number]{
  const n=(2**z)*unit, y=Math.tan(Math.min(85.05112878,Math.max(-85.05112878,p.lat))*Math.PI/180);
  return [(p.lon+180)/360*n,(1-Math.asinh(y)/Math.PI)*n/2];
}
export const mapWidth=320,mapHeight=240;
export function transportMapLayout(points:Coordinate[]){
  if(!points.length)return null;
  let z=17,xy: [number,number][]=[];
  const limits=()=>{
    xy=points.map(p=>world(p,z));
    const x=xy.map(p=>p[0]),y=xy.map(p=>p[1]);
    return [Math.min(...x),Math.max(...x),Math.min(...y),Math.max(...y)];
  };
  let [xmin,xmax,ymin,ymax]=limits();
  while(z>2&&(xmax-xmin>mapWidth-56||ymax-ymin>mapHeight-56)){z--;[xmin,xmax,ymin,ymax]=limits();}
  const left=(xmin+xmax-mapWidth)/2,top=(ymin+ymax-mapHeight)/2;
  const trans=(p:Coordinate)=>{const [x,y]=world(p,z);return [x-left,y-top] as const;};
  const tiles:{x:number;y:number;z:number;left:number;top:number}[]=[];
  const xmaxTile=Math.floor((left+mapWidth-1)/unit),ymaxTile=Math.floor((top+mapHeight-1)/unit);
  for(let x=Math.floor(left/unit);x<=xmaxTile;x++)for(let y=Math.floor(top/unit);y<=ymaxTile;y++){
    if(y<0||y>=2**z)continue;
    tiles.push({x:(x+2**z)%(2**z),y,z,left:x*unit-left,top:y*unit-top});
  }
  return {trans,tiles};
}

/**
 * The plain route schematic (no street tiles): placed stops and the bus fitted into a 320 x 240 box, north up. Stops still
 * waiting for a position are left out; the bus is part of the frame, so it is drawn even when no stop is placed yet.
 */
export function schematicFrame(points:readonly {lat:number|null;lon:number|null}[]){
  const valid=points.filter((p):p is Coordinate=>p.lat!==null&&p.lon!==null&&Number.isFinite(p.lat)&&Number.isFinite(p.lon));
  const lats=valid.map(t=>t.lat),lons=valid.map(t=>t.lon);
  const minLa=Math.min(...lats),maxLa=Math.max(...lats),minLo=Math.min(...lons),maxLo=Math.max(...lons);
  return (p:Coordinate)=>[valid.length<2?160:32+(p.lon-minLo)/Math.max(.001,maxLo-minLo)*256,
    valid.length<2?120:206-(p.lat-minLa)/Math.max(.001,maxLa-minLa)*172] as const;
}
