// A real street map (OpenStreetMap tiles, NEXUS_TRANSPORT_TILES_ENABLED) of a bus's stops, drawn on the page itself with no
// script, so it shows the same on a phone, in the installed app and on the parents' link. Stops with a saved place are
// numbered in road order and joined by a line; the rider's own stop is larger; the bus shows where it was last seen.
// With no stop placed yet it shows Mysuru. Google Maps stays a separate "Open in Google Maps" link wherever it is offered.
import { editorHeight, editorLayout, editorWidth, fitView, type View } from "../../lib/transport/route-setup";
import styles from "./street-map.module.css";

export type MapStop = { id: string; label: string; lat: number | null; lon: number | null; mine?: boolean };
const mysuru: View = { lat: 12.3, lon: 76.65, zoom: 12 };

export function StreetMap({ tiles, stops, bus = null, label }: { tiles: string | null; stops: readonly MapStop[];
  bus?: { lat: number; lon: number } | null; label: string }) {
  if (!tiles) return null;
  const placed = stops.flatMap((s, i) => s.lat !== null && s.lon !== null && Number.isFinite(s.lat) && Number.isFinite(s.lon)
    ? [{ ...s, lat: s.lat, lon: s.lon, n: i + 1 }] : []);
  const view = fitView([...placed, ...(bus ? [bus] : [])]) ?? mysuru;
  const layout = editorLayout({ ...view, zoom: Math.min(view.zoom, 17) });
  const path = placed.map(s => layout.toScreen(s.lat, s.lon).join(",")).join(" ");
  const at = bus ? layout.toScreen(bus.lat, bus.lon) : null;
  const missing = stops.length - placed.length;
  return <figure className={styles.figure}>
    <div className={styles.map}>
      {layout.tiles.map(t => {
        const src = tiles.replace("{z}", String(t.z)).replace("{x}", String(t.x)).replace("{y}", String(t.y));
        // eslint-disable-next-line @next/next/no-img-element
        return <img key={`${t.z}/${t.x}/${t.y}/${t.left}`} src={src} alt="" referrerPolicy="origin" draggable={false} width={256} height={256} loading="lazy"
          className={styles.tile} style={{ left: `${t.left / editorWidth * 100}%`, top: `${t.top / editorHeight * 100}%`, width: `${256 / editorWidth * 100}%` }} />;
      })}
      <svg viewBox={`0 0 ${editorWidth} ${editorHeight}`} className={styles.overlay} role="img"
        aria-label={`${label}. ${placed.length} of ${stops.length} stops shown on the map.${at ? " The bus is shown where it was last seen." : ""}`}>
        {placed.length > 1 && <polyline points={path} className={styles.route} />}
        {placed.map(s => { const [x, y] = layout.toScreen(s.lat, s.lon);
          return <g key={s.id} transform={`translate(${x} ${y})`} className={s.mine ? styles.mine : styles.stop}><title>{`${s.n}. ${s.label}`}</title>
            <circle r={s.mine ? 15 : 11} className={styles.dot} /><text textAnchor="middle" dy="0.35em" className={styles.num}>{s.n}</text></g>; })}
        {at && <g transform={`translate(${at[0]} ${at[1]})`} className={styles.bus}><circle r="14" className={styles.dot} />
          <text textAnchor="middle" dy="0.35em" className={styles.num}>BUS</text></g>}
      </svg>
    </div>
    <figcaption className={styles.caption}>
      {placed.length ? (missing ? `${missing} ${missing === 1 ? "stop isn’t" : "stops aren’t"} on the map yet. They show once their place is saved.` : "All stops are on the map.")
        : "Mysuru. The stops show here once their place is saved."}
      {" "}<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a>
    </figcaption>
  </figure>;
}
