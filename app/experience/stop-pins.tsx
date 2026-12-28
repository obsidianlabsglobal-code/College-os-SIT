"use client";
// Bus-list stop places (db/999_zzzzzzzzzzz_bus_trips.sql): the office places a pin for a stop that has none, drags or types a
// better one, confirms a pin a driver's or rider's phone placed, or removes a wrong one. Each change is saved at once and
// reaches the published stops and the running trip. Keyboard users type a position; the map is an extra.
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition, type PointerEvent } from "react";
import { stopPinAction } from "../actions/bus-list";
import { editorHeight, editorLayout, editorWidth, fitView, typedPosition, type View } from "../../lib/transport/route-setup";
import { outOfOrderStops, sameStopName } from "../../lib/transport/stop-names";
import editor from "./route-setup.module.css";
import styles from "./stop-pins.module.css";
import { noAnswer } from "../../lib/lost-answer";

export type PinStop = { id: string; order: number; label: string; lat: number | null; lon: number | null;
  placedBy: "office" | "driver" | "rider" | null; confirmed: boolean; time?: string | null; riders?: number };
type Found = { name: string; lat: number; lon: number };
// Place search: one request to OpenStreetMap's Nominatim from the office's own browser, only when they press Find, within
// the Mysuru area (its usage policy: no search-as-you-type, light use, credit shown). Results are suggestions to check.
const searchUrl = (q: string) => `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=in&bounded=1&viewbox=76.3,12.7,77.0,12.0&q=${encodeURIComponent(q)}`;
const twelve = (t: string) => { const [h, m] = t.split(":").map(Number); return `${(h! + 11) % 12 + 1}:${String(m).padStart(2, "0")} ${h! < 12 ? "AM" : "PM"}`; };
const source = { office: "Placed by the office", driver: "Placed by the driver’s phone — check it", rider: "Placed by a rider at the stop — check it" } as const;

export function StopPins({ institution, role, route, stops, tiles, home }: { institution: string; role: string;
  route: { id: string; code: string; area: string }; stops: PinStop[]; tiles: string | null; home: View | null }) {
  const router = useRouter();
  const placed = stops.filter(s => s.lat !== null && s.lon !== null) as (PinStop & { lat: number; lon: number })[];
  const [view, setView] = useState<View>(() => fitView(placed) ?? home ?? { lat: 12.3, lon: 76.65, zoom: 12 });
  const [chosen, setChosen] = useState<string | null>(stops.find(s => s.lat === null)?.id ?? null);
  const [pending, setPending] = useState<{ lat: number; lon: number } | null>(null);
  const [typed, setTyped] = useState("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();
  const [joining, setJoining] = useState<string | null>(null);
  const [query, setQuery] = useState(() => { const f = stops.find(s => s.lat === null); return f ? `${f.label}, Mysuru` : ""; });
  const [found, setFound] = useState<Found[] | null>(null);
  const [searching, setSearching] = useState(false);
  const misplaced = useMemo(() => outOfOrderStops(stops), [stops]);
  const surface = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ x: number; y: number; view: View; moved: boolean } | null>(null);
  const layout = useMemo(() => editorLayout(view), [view]);
  const current = stops.find(s => s.id === chosen) ?? null;

  const find = async () => {
    const q = query.trim();
    if (q.length < 3) { setNote({ ok: false, text: "Type a place name to search for." }); return; }
    setSearching(true); setFound(null); setNote(null);
    try {
      const r = await fetch(searchUrl(q), { headers: { "Accept-Language": "en" } });
      if (!r.ok) throw new Error(String(r.status));
      const rows = (await r.json()) as { display_name: string; lat: string; lon: string }[];
      setFound(rows.map(x => ({ name: x.display_name, lat: Number(x.lat), lon: Number(x.lon) })).filter(x => Number.isFinite(x.lat) && Number.isFinite(x.lon)));
    } catch { setNote({ ok: false, text: "The map search didn’t answer. Try again in a moment, or tap the map." }); }
    finally { setSearching(false); }
  };
  const choose = (id: string | null) => {
    setChosen(id); setPending(null); setNote(null); setFound(null);
    const s = stops.find(x => x.id === id);
    setQuery(s ? `${s.label}, Mysuru` : "");
    if (s && s.lat !== null && s.lon !== null) setView(v => ({ lat: s.lat!, lon: s.lon!, zoom: Math.max(v.zoom, 16) }));
  };
  const alike = current ? placed.filter(s => s.id !== current.id && sameStopName(s.label, current.label)) : [];
  const send = (input: { operation: "place" | "confirm" | "clear" | "move" | "join"; stop: string; lat?: number; lon?: number; direction?: "up" | "down"; into?: string }) => start(async () => {
    const r = await stopPinAction(institution, role, { ...input, route: route.id }).catch(noAnswer);
    setNote(r.error ? { ok: false, text: r.error } : { ok: true, text: r.message ?? "Saved." });
    if (!r.error) { setPending(null); setTyped(""); setFound(null); setJoining(null); router.refresh(); }
  });
  const point = (e: { clientX: number; clientY: number }) => {
    const r = surface.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width * editorWidth, (e.clientY - r.top) / r.height * editorHeight] as const;
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button > 0) return;
    const [x, y] = point(e);
    gesture.current = { x, y, view, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g) return;
    const [x, y] = point(e);
    if (Math.hypot(x - g.x, y - g.y) > 4) g.moved = true;
    if (g.moved) setView({ ...editorLayout(g.view).toPosition(editorWidth / 2 - (x - g.x), editorHeight / 2 - (y - g.y)), zoom: g.view.zoom });
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    gesture.current = null;
    if (g && !g.moved && current) { const [x, y] = point(e); setPending(layout.toPosition(x, y)); }
  };
  const zoom = (by: number) => setView(v => ({ ...v, zoom: Math.min(19, Math.max(3, v.zoom + by)) }));
  const shown = placed.map(s => ({ s, at: layout.toScreen(s.lat, s.lon) }));
  const pendingAt = pending ? layout.toScreen(pending.lat, pending.lon) : null;

  return <section className={`panel stack ${editor.editor}`} aria-labelledby="stop-pins-title" id="stop-pins">
    <h2 id="stop-pins-title">{route.code} · {route.area}</h2>
    <p className="meta">{stops.length - placed.length} of {stops.length} stops have no place yet · {placed.filter(s => !s.confirmed).length} placed by a phone to check</p>
    {current ? <p role="status">Placing <strong>{current.order}. {current.label}</strong>{tiles ? ": tap the map where the bus stops, or type a position below." : ": type its position below."}</p>
      : <p>Choose a stop below to place or move its pin.</p>}
    {tiles && <>
      <div className={editor.mapTools}>
        <button type="button" className="button secondary" onClick={() => zoom(1)} aria-label="Zoom in">+</button>
        <button type="button" className="button secondary" onClick={() => zoom(-1)} aria-label="Zoom out">−</button>
      </div>
      <div ref={surface} className={editor.map} role="application" tabIndex={0} onPointerDown={down} onPointerMove={drag} onPointerUp={up}
        onPointerCancel={() => { gesture.current = null; }} aria-label="Street map. Drag to move, tap to place the chosen stop.">
        {layout.tiles.map(t => {
          const src = tiles.replace("{z}", String(t.z)).replace("{x}", String(t.x)).replace("{y}", String(t.y));
          // eslint-disable-next-line @next/next/no-img-element
          return <img key={`${t.z}/${t.x}/${t.y}/${t.left}`} src={src} alt="" referrerPolicy="origin" draggable={false} width={256} height={256} className={editor.tile}
            style={{ left: `${t.left / editorWidth * 100}%`, top: `${t.top / editorHeight * 100}%`, width: `${256 / editorWidth * 100}%` }} />;
        })}
        <svg viewBox={`0 0 ${editorWidth} ${editorHeight}`} className={editor.overlay} role="img" aria-label={`${placed.length} stops with a place on the map`}>
          {shown.map(({ s, at }) => <g key={s.id} transform={`translate(${at[0]} ${at[1]})`} className={s.confirmed ? styles.pin : styles.unchecked}>
            <circle r="11" className={styles.dot} /><text textAnchor="middle" dy="0.35em" className={styles.num}>{s.order}</text></g>)}
          {pendingAt && current && <g transform={`translate(${pendingAt[0]} ${pendingAt[1]})`} className={styles.pending}>
            <circle r="13" className={styles.dot} /><text textAnchor="middle" dy="0.35em" className={styles.num}>{current.order}</text></g>}
        </svg>
      </div>
      <p className={editor.credit}><a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a></p>
    </>}
    {current && <div className={styles.actions}>
      <form className={editor.goTo} onSubmit={e => { e.preventDefault(); void find(); }}>
        <label>Find {current.label} on the map<input value={query} onChange={e => setQuery(e.target.value)} placeholder="Place name, Mysuru" /></label>
        <button className="button secondary" disabled={searching}>{searching ? "Searching…" : "Find"}</button>
      </form>
      {found && (found.length ? <ul className={styles.found} aria-label="Places found">{found.map((f, n) => <li key={n}>
        <button type="button" className="button secondary" onClick={() => { setPending({ lat: f.lat, lon: f.lon }); setView({ lat: f.lat, lon: f.lon, zoom: 17 }); }}>
          {f.name.split(",").slice(0, 3).join(",")}</button></li>)}
        <li className="meta">Search results come from OpenStreetMap and can be wrong. Check the pin sits on the road where the bus stops.</li></ul>
        : <p className="meta">No place found with that name. Try a nearby landmark, or tap the map.</p>)}
      {alike.length > 0 && <div className="row" aria-label="Stops with a similar name">
        {alike.map(a => <button key={a.id} type="button" className="button secondary" onClick={() => { setPending({ lat: a.lat, lon: a.lon }); setView({ lat: a.lat, lon: a.lon, zoom: 17 }); }}>
          Same spot as {a.order}. {a.label}</button>)}
      </div>}
      <form className={editor.goTo} onSubmit={e => { e.preventDefault(); const p = typedPosition(typed);
        if (!p) { setNote({ ok: false, text: "Type a position like 12.3051, 76.6551 (latitude, longitude)." }); return; }
        setPending(p); setView(v => ({ ...p, zoom: Math.max(v.zoom, 16) })); }}>
        <label>Position of {current.label}<input value={typed} onChange={e => setTyped(e.target.value)} placeholder="12.3051, 76.6551" inputMode="decimal" /></label>
        <button className="button secondary">Show on map</button>
      </form>
      <div className="row">
        <button type="button" className="button" disabled={!pending || busy} onClick={() => pending && send({ operation: "place", stop: current.id, ...pending })}>
          {busy ? "Saving…" : "Save this pin"}</button>
        <button type="button" className="button secondary" onClick={() => choose(null)}>Cancel</button>
      </div>
      {pending && <p className="meta">New pin at {pending.lat.toFixed(5)}, {pending.lon.toFixed(5)}. Not saved yet.</p>}
    </div>}
    {note && <p role={note.ok ? "status" : "alert"}>{note.text}</p>}
    <p className="meta">Stops run in pickup order. Move a stop up or down to match the road; the pickup times stay in order.</p>
    <ol className={editor.stops} aria-label="Stops in pickup order">
      {stops.map((s, n) => { const above = n > 0 ? stops[n - 1]! : null; return <li key={s.id} className={editor.stop}>
        <span className={editor.number} aria-hidden="true">{s.order}</span>
        <div className={editor.fields}>
          <p><strong>{s.label}</strong>{s.time ? ` · ${twelve(s.time)}` : ""}{s.riders !== undefined ? ` · ${s.riders} ${s.riders === 1 ? "rider" : "riders"}` : ""}</p>
          <p className="meta">{s.lat === null ? "No place on the map yet" : !s.confirmed && s.placedBy && s.placedBy !== "office" ? source[s.placedBy] : s.placedBy ? source.office : "On the map"}</p>
          {misplaced.has(s.id) && <p className={styles.warn}>May be out of road order: its pin is closer to the first stop than an earlier stop. Check the pin, or move the stop.</p>}
          <div className="row">
            <button type="button" className="button secondary" disabled={busy} aria-pressed={chosen === s.id} onClick={() => choose(s.id)}>
              {s.lat === null ? "Place pin" : "Move pin"}</button>
            {s.lat !== null && !s.confirmed && <button type="button" className="button" disabled={busy} onClick={() => send({ operation: "confirm", stop: s.id })}>Looks right — confirm</button>}
            {s.lat !== null && <button type="button" className="button secondary" disabled={busy} onClick={() => send({ operation: "clear", stop: s.id })}>Remove pin</button>}
            <button type="button" className="button secondary" disabled={busy || s.order === stops[0]?.order} aria-label={`Move ${s.label} one stop earlier`}
              onClick={() => send({ operation: "move", stop: s.id, direction: "up" })}>Move up</button>
            <button type="button" className="button secondary" disabled={busy || s.order === stops[stops.length - 1]?.order} aria-label={`Move ${s.label} one stop later`}
              onClick={() => send({ operation: "move", stop: s.id, direction: "down" })}>Move down</button>
            {above && <button type="button" className="button secondary" disabled={busy} aria-expanded={joining === s.id}
              onClick={() => setJoining(joining === s.id ? null : s.id)}>Same place as {above.order}</button>}
          </div>
          {above && joining === s.id && <div className={styles.join} role="group" aria-label={`Join ${s.label} with ${above.label}`}>
            <p>Join <strong>{above.order}. {above.label}</strong> and <strong>{s.order}. {s.label}</strong> into one stop? Riders of both move to the
              one that stays, on the morning and evening trips. Which name should stay?</p>
            {s.time !== undefined && above.time !== s.time && <p className={styles.warn}>Their pickup times differ, so they can’t be joined.</p>}
            <div className="row">
              <button type="button" className="button" disabled={busy} onClick={() => send({ operation: "join", stop: s.id, into: above.id })}>Keep “{above.label}”</button>
              <button type="button" className="button" disabled={busy} onClick={() => send({ operation: "join", stop: above.id, into: s.id })}>Keep “{s.label}”</button>
              <button type="button" className="button secondary" onClick={() => setJoining(null)}>Cancel</button>
            </div>
          </div>}
        </div>
      </li>; })}
    </ol>
  </section>;
}
