"use client";
// Row 228 (Bible p25 TO): the transport office's route map editor. Click the street map to add stops in order, drag a stop to
// fix its position, name it and set its pickup time, then save the list as a draft. Publishing stays a separate step that
// runs the existing stop-publishing rules. Keyboard and no-script users keep the coordinate list form on the Transport page.
import { wallTime } from "../../lib/time-format";
import { useActionState, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { routeDraftAction } from "../actions/route-setup";
import type { ActionState } from "../actions/workflow";
import { clockMinutes, clockText, editorHeight, editorLayout, editorWidth, fitView, stopListProblem, typedPosition, type View } from "../../lib/transport/route-setup";
import styles from "./route-setup.module.css";

type Stop = { key: number; id?: string; label: string; lat: number; lon: number; time: string; saved?: number };
export type EditorRoute = { id: string; code: string; label: string; direction: string };
export type EditorStart = { stops: { id: string; label: string; lat: number; lon: number; offset: number }[]; after: number; source: "draft" | "published" | "empty" };

let counter = 0;
const nextKey = () => ++counter;

export function RouteMapEditor({ institution, route, start, base, tiles, home }: {
  institution: string; route: EditorRoute; start: EditorStart; base: string | null; tiles: string | null; home: View | null;
}) {
  const baseMinutes = base ? clockMinutes(base) : null;
  const [stops, setStops] = useState<Stop[]>(() => start.stops.map(s => ({ key: nextKey(), id: s.id, label: s.label, lat: s.lat, lon: s.lon,
    saved: s.offset, time: baseMinutes === null ? "" : clockText(baseMinutes + s.offset) })));
  const [view, setView] = useState<View>(() => fitView(start.stops) ?? home ?? { lat: 22.5, lon: 79, zoom: 4 });
  const [goTo, setGoTo] = useState("");
  const [goError, setGoError] = useState("");
  const [state, save, busy] = useActionState<ActionState, FormData>(routeDraftAction, {});
  const surface = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ kind: "pan" | "stop"; index: number; x: number; y: number; view: View; moved: boolean } | null>(null);
  const layout = useMemo(() => editorLayout(view), [view]);

  const offsets = useMemo(() => {
    const first = clockMinutes(stops[0]?.time ?? "");
    return stops.map(s => { const t = clockMinutes(s.time); return first === null || t === null ? NaN : t - first; });
  }, [stops]);
  const list = stops.map((s, i) => ({ ...(s.id ? { id: s.id } : {}), label: s.label, lat: s.lat, lon: s.lon, offset: offsets[i] }));
  const problem = stopListProblem(list);

  const point = (e: { clientX: number; clientY: number }) => {
    const r = surface.current!.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width * editorWidth, (e.clientY - r.top) / r.height * editorHeight] as const;
  };
  const update = (i: number, change: Partial<Stop>) => setStops(all => {
    const next = all.map((s, n) => n === i ? { ...s, ...change } : s);
    // Typing the first pickup time fills empty later times from the saved minutes after the first stop.
    if (i === 0 && change.time !== undefined) {
      const first = clockMinutes(change.time);
      if (first !== null) return next.map((s, n) => n > 0 && !s.time && s.saved !== undefined && first + s.saved < 1440 ? { ...s, time: clockText(first + s.saved) } : s);
    }
    return next;
  });
  const add = (lat: number, lon: number) => setStops(all => [...all, { key: nextKey(), label: "", lat, lon, time: "" }]);
  const move = (i: number, by: number) => setStops(all => {
    const j = i + by;
    if (j < 0 || j >= all.length) return all;
    const next = [...all];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  const zoom = (by: number) => setView(v => ({ ...v, zoom: Math.min(19, Math.max(3, v.zoom + by)) }));
  const pan = (dx: number, dy: number) => setView(v => ({ ...editorLayout(v).toPosition(editorWidth / 2 + dx, editorHeight / 2 + dy), zoom: v.zoom }));

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (!tiles || e.button > 0) return;
    const stop = (e.target as Element).closest("[data-stop]");
    const [x, y] = point(e);
    gesture.current = { kind: stop ? "stop" : "pan", index: stop ? Number(stop.getAttribute("data-stop")) : -1, x, y, view, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const drag = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    if (!g) return;
    const [x, y] = point(e);
    if (Math.hypot(x - g.x, y - g.y) > 4) g.moved = true;
    if (!g.moved) return;
    const start = editorLayout(g.view);
    if (g.kind === "stop") { const p = start.toPosition(x, y); update(g.index, { lat: p.lat, lon: p.lon }); }
    else setView({ ...start.toPosition(editorWidth / 2 - (x - g.x), editorHeight / 2 - (y - g.y)), zoom: g.view.zoom });
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const g = gesture.current;
    gesture.current = null;
    if (g && g.kind === "pan" && !g.moved) { const [x, y] = point(e); const p = layout.toPosition(x, y); add(p.lat, p.lon); }
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, [number, number]> = { ArrowUp: [0, -80], ArrowDown: [0, 80], ArrowLeft: [-80, 0], ArrowRight: [80, 0] };
    if (step[e.key]) { e.preventDefault(); pan(...step[e.key]); }
    else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoom(1); }
    else if (e.key === "-") { e.preventDefault(); zoom(-1); }
    else if (e.key === "Enter") { e.preventDefault(); add(view.lat, view.lon); }
  };
  const placed = stops.map(s => Number.isFinite(s.lat) && Number.isFinite(s.lon) ? layout.toScreen(s.lat, s.lon) : null);
  const line = placed.flatMap(p => p ? [p.join(",")] : []).join(" ");

  return <section className={`panel stack ${styles.editor}`} aria-labelledby="route-map-editor-title" id="map-editor">
    <h2 id="route-map-editor-title">{route.code} · {route.label}</h2>
    <p className="meta">{route.direction === "inbound" ? "To campus" : "From campus"} · {start.source === "draft" ? "Editing the saved draft" :
      start.source === "published" ? "Starting from the published stops" : "No stops yet"}</p>
    {tiles ? <>
      <p>Click the map where the bus stops, in the order it picks students up. Drag a stop to fix its spot. Drag the map to move around.</p>
      <div className={styles.mapTools}>
        <button type="button" className="button secondary" onClick={() => zoom(1)} aria-label="Zoom in">+</button>
        <button type="button" className="button secondary" onClick={() => zoom(-1)} aria-label="Zoom out">−</button>
        {stops.some(s => Number.isFinite(s.lat)) && <button type="button" className="button secondary" onClick={() => { const v = fitView(stops); if (v) setView(v); }}>Show all stops</button>}
        <form className={styles.goTo} onSubmit={e => {
          e.preventDefault();
          const p = typedPosition(goTo);
          if (!p) { setGoError("Paste a position like 12.3051, 76.6551 (latitude, longitude)."); return; }
          setGoError(""); setView({ ...p, zoom: Math.max(view.zoom, 16) });
        }}>
          <label>Go to a position<input value={goTo} onChange={e => setGoTo(e.target.value)} placeholder="12.3051, 76.6551" inputMode="decimal" /></label>
          <button className="button secondary">Go</button>
        </form>
      </div>
      {goError && <p role="alert">{goError}</p>}
      <div ref={surface} className={styles.map} role="application" tabIndex={0} onPointerDown={down} onPointerMove={drag} onPointerUp={up} onPointerCancel={() => { gesture.current = null; }}
        onKeyDown={keys} aria-label="Street map. Arrow keys move the map, plus and minus zoom, Enter adds a stop at the centre.">
        {layout.tiles.map(t => {
          const src = tiles.replace("{z}", String(t.z)).replace("{x}", String(t.x)).replace("{y}", String(t.y));
          // eslint-disable-next-line @next/next/no-img-element
          return <img key={`${t.z}/${t.x}/${t.y}/${t.left}`} src={src} alt="" referrerPolicy="origin" draggable={false} width={256} height={256} className={styles.tile}
            style={{ left: `${t.left / editorWidth * 100}%`, top: `${t.top / editorHeight * 100}%`, width: `${256 / editorWidth * 100}%` }} />;
        })}
        <svg viewBox={`0 0 ${editorWidth} ${editorHeight}`} className={styles.overlay} role="img"
          aria-label={stops.length ? `Route with ${stops.length} stops in order: ${stops.map((s, i) => `${i + 1} ${s.label || "unnamed"}`).join(", ")}` : "No stops placed yet"}>
          <path className={styles.crosshair} d={`M${editorWidth / 2 - 8} ${editorHeight / 2}h16M${editorWidth / 2} ${editorHeight / 2 - 8}v16`} />
          {line && <polyline className={styles.route} points={line} />}
          {placed.map((p, i) => p && <g key={stops[i].key} data-stop={i} transform={`translate(${p[0]} ${p[1]})`} className={styles.pin}>
            <circle r="16" className={styles.hit} /><circle r="11" className={styles.dot} /><text textAnchor="middle" dy="0.35em">{i + 1}</text>
          </g>)}
        </svg>
      </div>
      <p className={styles.credit}><a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a></p>
    </> : <p className="meta">The street map is switched off on this server, so type each stop’s position (copy it from any maps app as latitude, longitude). The stops still save and publish the same way.</p>}

    <ol className={styles.stops} aria-label="Stops in pickup order">
      {stops.map((s, i) => <li key={s.key} className={styles.stop}>
        <span className={styles.number} aria-hidden="true">{i + 1}</span>
        <div className={styles.fields}>
          <label>Stop {i + 1} name<input value={s.label} maxLength={120} required onChange={e => update(i, { label: e.target.value })} /></label>
          <label>Stop {i + 1} pickup time (IST)<input type="time" value={s.time} required onChange={e => update(i, { time: e.target.value })} /></label>
          {!s.time && s.saved !== undefined && i > 0 && <p className="meta">Saved as {s.saved} min after the first stop. Enter the first stop’s time to fill this in.</p>}
          <details><summary>{Number.isFinite(s.lat) ? `Position ${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}` : "Position needed"}</summary>
            <label>Stop {i + 1} latitude<input type="number" step="any" min={-90} max={90} value={Number.isFinite(s.lat) ? s.lat : ""} onChange={e => update(i, { lat: e.target.value === "" ? NaN : Number(e.target.value) })} /></label>
            <label>Stop {i + 1} longitude<input type="number" step="any" min={-180} max={180} value={Number.isFinite(s.lon) ? s.lon : ""} onChange={e => update(i, { lon: e.target.value === "" ? NaN : Number(e.target.value) })} /></label>
          </details>
        </div>
        <div className={styles.order}>
          <button type="button" className="button secondary" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move stop ${i + 1} earlier`}>↑</button>
          <button type="button" className="button secondary" disabled={i === stops.length - 1} onClick={() => move(i, 1)} aria-label={`Move stop ${i + 1} later`}>↓</button>
          <button type="button" className="button secondary" onClick={() => setStops(all => all.filter((_, n) => n !== i))} aria-label={`Remove stop ${i + 1}`}>✕</button>
        </div>
      </li>)}
    </ol>
    {!stops.length && <p className="empty-state">{tiles ? "No stops yet. Click the map at the first pickup point." : "No stops yet. Add the first pickup point."}</p>}
    <p><button type="button" className="button secondary" onClick={() => tiles ? add(view.lat, view.lon) : add(NaN, NaN)}>
      {tiles ? "Add a stop at the map centre" : "Add a stop"}</button></p>

    <form action={save} className="stack">
      <input type="hidden" name="institution" value={institution} />
      <input type="hidden" name="operation" value="save-route-draft" />
      <input type="hidden" name="route" value={route.id} />
      <input type="hidden" name="after" value={start.after} />
      <input type="hidden" name="stops" value={JSON.stringify(list)} />
      {problem ? <p className="meta" aria-live="polite">Before saving: {problem}</p> :
        <p className="meta" aria-live="polite">{stops.length} stops · first pickup {wallTime(stops[0].time)} IST · last pickup {wallTime(stops.at(-1)!.time)} IST</p>}
      <div><button className="button" disabled={busy || Boolean(problem)}>{busy ? "Saving…" : "Save as draft"}</button></div>
      {state.error && <p role="alert">{state.error}</p>}
      {state.message && <p role="status">{state.message}</p>}
    </form>
  </section>;
}
