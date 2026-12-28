import { attendancePercentage } from "../../lib/attendance-math";
import { clockTime, wallTime } from "../../lib/time-format";
import type { ReactNode } from "react";
import styles from "./campus3-charts.module.css";
import { Sparkline } from "./sparkline";

// Campus lane 3 visuals (11 Dec, Design Bible rows 87, 107, 132, 146, 296, 355, 361, 363, 364, 367, 413). Real records only:
// every drawing sits beside a visible text version (a list, tiles or a board) and draws nothing when there is no record.
// No database imports here, so the rider's live bus page (a client component) can use the pulse styles too.

export const pulseStyles = { ring: styles.pulseRing, label: styles.pulseLabel, labelText: styles.pulseLabelText };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ist = (d: Date | string) => `${clockTime(d)} IST`;

/* ---------- Row 132: fleet map ---------- */

export type FleetMapData = { routes: { id: string; label: string; direction: string; active: number; stops: { label: string; x: number; y: number }[] }[];
  buses: { key: string; route_id: string; route: string; vehicle: string; mode: "live" | "simulated"; signal: "receiving" | "stale"; received: Date; x: number; y: number; outside: boolean }[] | null;
  waiting: number };
const signalText = { receiving: "Receiving positions", stale: "Signal is stale" };

/** One schematic of every published route (straight lines between stops in order), with numbered bus dots for the transport office. */
export function FleetMap({ map, title, width = 360, height = 240 }: { map: FleetMapData; title: string; width?: number; height?: number }) {
  if (!map.routes.length) return null;
  const cat = new Map(map.routes.map((r, i) => [r.id, String(i % 4 + 1)]));
  const buses = map.buses ?? [];
  const words = `${title}: ${plural(map.routes.length, "route")}, ${plural(map.routes.reduce((n, r) => n + r.stops.length, 0), "stop")}.`
    + (map.buses ? ` ${buses.length ? buses.map((b, i) => `Bus ${i + 1}, ${b.vehicle} on ${b.route}: ${signalText[b.signal].toLowerCase()}`).join("; ") : "No bus position to show"}.` : "");
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.mapFrame}>
      <svg viewBox={`0 0 ${width} ${height}`} className={styles.mapSvg} role="img" aria-label={words}>
        {map.routes.map(r => <g key={r.id} data-cat={cat.get(r.id)} className={styles.route}>
          <polyline className={styles.routeCasing} points={r.stops.map(s => `${s.x},${s.y}`).join(" ")} />
          <polyline className={styles.routeLine} points={r.stops.map(s => `${s.x},${s.y}`).join(" ")} />
          {r.stops.map((s, i) => <circle key={i} cx={s.x} cy={s.y} r={i === 0 || i === r.stops.length - 1 ? 4.5 : 3} className={styles.stop}>
            <title>{`${r.label}: stop ${i + 1}, ${s.label}`}</title></circle>)}
        </g>)}
        {buses.map((b, i) => <g key={b.key} transform={`translate(${b.x} ${b.y})`} className={styles.bus} data-signal={b.signal}>
          {b.signal === "receiving" && <circle r="9" className={styles.busPulse} />}
          <circle r="9.5" className={styles.busDot} />
          <text className={styles.busNumber} textAnchor="middle" dy="0.35em">{i + 1}</text>
          <title>{`${i + 1}. ${b.vehicle} · ${b.route} · ${signalText[b.signal]} · last received ${ist(b.received)}`}</title>
        </g>)}
      </svg>
    </div>
    <p className={styles.key}>{map.routes.map(r => <span key={r.id} data-cat={cat.get(r.id)}>{r.label}</span>)}
      {map.buses && <><span data-bus="receiving">Bus receiving positions</span><span data-bus="stale">Bus signal stale</span></>}</p>
    <ol className={styles.textList} aria-label="Routes on the map">{map.routes.map(r => <li key={r.id}>
      <strong>{r.label}</strong> · {r.direction === "inbound" ? "To campus" : "From campus"} · {plural(r.stops.length, "stop")} · {r.stops[0].label} to {r.stops.at(-1)!.label}
      {r.active > 0 && <> · {r.active} on the road now</>}</li>)}</ol>
    {map.buses && (buses.length ? <ol className={styles.textList} aria-label="Bus dots on the map">{buses.map(b => <li key={b.key}>
      <strong>{b.vehicle}</strong> · {b.route} · {b.mode === "simulated" ? "Fictional" : "Live"} · {signalText[b.signal]} · last received {ist(b.received)}
      {b.outside && " · beyond the drawn routes, shown at the edge"}</li>)}</ol> : null)}
    <p className={styles.note}>{map.buses
      ? `Straight lines join stops in order; they are not road directions. Each dot is a bus's last accepted position.${map.waiting ? ` ${plural(map.waiting, "active bus", "active buses")} waiting for a first position.` : ""}`
      : "Straight lines join stops in order; they are not road directions. Bus positions are not shown in this view."}</p>
  </figure>;
}

/* ---------- Row 363: dispatch board ---------- */

export type DispatchTrip = { id: string; route: string; vehicle: string; mode: "live" | "simulated"; service_state: string; departure: Date | string;
  started_at: Date | string | null; ended_at: Date | string | null; last_position: string | null };
const lanes = [
  { key: "waiting", title: "Not started", family: "sky", states: ["scheduled", "preparing"] },
  { key: "road", title: "On the road", family: "mint", states: ["active"] },
  { key: "held", title: "Delayed or paused", family: "apricot", states: ["delayed", "paused"] },
  { key: "done", title: "Arrived", family: "lavender", states: ["completed"] },
  { key: "off", title: "Cancelled", family: "rose", states: ["cancelled"] },
] as const;

/** Today's trips as a board by state. The cards are the text; nothing here changes a trip. */
export function DispatchBoard({ trips, title }: { trips: readonly DispatchTrip[]; title: string }) {
  if (!trips.length) return null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.board} role="group" aria-label={title}>{lanes.map(lane => {
      const cards = trips.filter(t => (lane.states as readonly string[]).includes(t.service_state));
      return <div key={lane.key} className={styles.lane} data-family={lane.family}>
        <h4>{lane.title} <span>{cards.length}</span></h4>
        {cards.length ? <ul>{cards.map(t => <li key={t.id}>
          <strong>{t.vehicle}</strong><span>{t.route}</span>
          <small>{t.service_state === "completed" && t.ended_at ? `Ended ${ist(t.ended_at)}`
            : t.started_at && t.service_state !== "scheduled" && t.service_state !== "preparing" ? `Started ${ist(t.started_at)}` : `Leaves ${ist(t.departure)}`}
            {t.service_state === "preparing" && " · Getting ready"}{t.service_state === "paused" && " · Stopped for safety"}{t.service_state === "delayed" && " · Delayed"}
            {t.mode === "simulated" && " · Fictional"}</small>
          {t.last_position && <small>Last position {ist(t.last_position)}</small>}
        </li>)}</ul> : <p>None</p>}
      </div>;
    })}</div>
  </figure>;
}

/* ---------- Row 146: guardian trip status card (no location, ever) ---------- */

const guardianSteps = ["Scheduled", "Getting ready", "On the way", "Arrived"];
const stepOf: Record<string, number> = { scheduled: 0, preparing: 1, active: 2, delayed: 2, paused: 2, completed: 3 };

/** Each of today's trips on the student's route: times and a four-step status track. Status words and times only. */
export function GuardianTripCards({ route, trips }: { route: string; trips: readonly { departs: string; arrives: string; status: string }[] }) {
  if (!trips.length) return null;
  return <ul className={styles.tripCards} aria-label={`Today's trips on ${route}`}>{trips.map((t, i) => {
    const cancelled = t.status === "cancelled", at = stepOf[t.status] ?? 0;
    const flag = t.status === "delayed" ? "Delayed" : t.status === "paused" ? "Stopped for safety" : cancelled ? "Cancelled" : null;
    return <li key={i} className={styles.tripCard} data-state={cancelled ? "cancelled" : flag ? "attention" : t.status === "completed" ? "done" : "normal"}>
      <div className={styles.tripTimes}>
        <span><small>Leaves</small><strong>{wallTime(t.departs)}</strong></span>
        <span className={styles.tripLine} aria-hidden="true" />
        <span><small>Reaches college</small><strong>{wallTime(t.arrives)}</strong></span>
      </div>
      {cancelled ? <p className={styles.tripFlag}>This trip is cancelled.</p>
        : <ol className={styles.tripSteps} aria-label="Trip progress">{guardianSteps.map((s, n) => <li key={s} data-step={n < at ? "done" : n === at ? "current" : "next"}>
          {n === at ? <strong>{s}{flag && n === 2 ? ` · ${flag}` : ""}</strong> : s}</li>)}</ol>}
    </li>;
  })}</ul>;
}

/* ---------- Row 364: campus twin ---------- */

export type TwinRoomData = { id: string; name: string; location: string; room_type: string | null; seats: number | null; busy: "class" | "booked" | null;
  until: Date | null; next: Date | null; taken_today: number };
const roomType: Record<string, string> = { classroom: "Classroom", lab: "Lab", seminar_hall: "Seminar hall", auditorium: "Auditorium" };

/** Rooms as tiles grouped by recorded location, each saying whether it is in use right now and when that changes today. */
export function CampusTwin({ rooms, title }: { rooms: readonly TwinRoomData[]; title: string }) {
  if (!rooms.length) return null;
  const groups = new Map<string, TwinRoomData[]>();
  for (const r of rooms) groups.set(r.location, [...(groups.get(r.location) ?? []), r]);
  const inUse = rooms.filter(r => r.busy).length;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <p className={styles.twinSummary}><strong>{inUse}</strong> in use now · <strong>{rooms.length - inUse}</strong> free · {plural(groups.size, "location")}</p>
    {[...groups].map(([location, list]) => {
      const busy = list.filter(r => r.busy).length;
      return <div key={location} className={styles.twinGroup}>
        <div className={styles.twinHead}><h4>{location}</h4><span>{busy} of {list.length} in use now</span></div>
        <span className={styles.twinStrip} aria-hidden="true">{list.map(r => <i key={r.id} data-busy={r.busy ?? "free"} />)}</span>
        <ul className={styles.twinTiles}>{list.map(r => <li key={r.id} data-busy={r.busy ?? "free"}>
          <strong>{r.name}</strong>
          <small>{[r.room_type ? roomType[r.room_type] : null, r.seats ? `${r.seats} seats` : null].filter(Boolean).join(" · ") || "Type and seats not recorded"}</small>
          <span className={styles.twinState}>{r.busy ? `In use now · ${r.busy === "class" ? "class" : "booked"}${r.until ? ` until ${ist(r.until)}` : ""}`
            : r.next ? `Free now · taken from ${ist(r.next)}` : "Free for the rest of today"}</span>
        </li>)}</ul>
      </div>;
    })}
    <p className={styles.note}>The college has not recorded floor plans or floor numbers, so rooms are grouped by the location written on each room. In use means a class on today’s timetable or an approved booking.</p>
  </figure>;
}

/* ---------- Rows 107 and 361: research portfolio cards and hub summary ---------- */

export type HubFigure = { label: string; value: number; detail?: string; tone?: "attention" };
/** A short row of figures with one proportion bar; the figures are the text. */
export function HubSummary({ title, figures, bar }: { title: string; figures: readonly HubFigure[]; bar?: { done: number; total: number; label: string } }) {
  if (!figures.some(f => f.value > 0)) return null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <dl className={styles.hub}>{figures.map(f => <div key={f.label} data-tone={f.tone}><dt>{f.label}</dt><dd>{f.value}</dd>{f.detail && <small>{f.detail}</small>}</div>)}</dl>
    {bar && bar.total > 0 && <div className={styles.progress}>
      <span className={styles.progressTrack} aria-hidden="true"><span style={{ inlineSize: `${Math.round(100 * bar.done / bar.total)}%` }} /></span>
      <p className={styles.note}>{bar.label}: {bar.done} of {bar.total} ({Math.round(100 * bar.done / bar.total)}%)</p>
    </div>}
  </figure>;
}

export type PortfolioProject = { id: string; title: string; department: string; lead: string; state: string; references: number;
  milestones: readonly { due_on: string; done_at: Date | string | null }[] };
const projectFamily: Record<string, string> = { proposed: "sky", approved: "mint", returned: "rose", completed: "lavender" };

/** One card per project: its state, milestone progress bar, what is past due and the next date. */
export function PortfolioCards({ projects, states, today, title }: { projects: readonly PortfolioProject[]; states: Record<string, string>; today: string; title: string }) {
  if (!projects.length) return null;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.cards}>{projects.map(p => {
      const done = p.milestones.filter(m => m.done_at).length, total = p.milestones.length;
      const late = p.milestones.filter(m => !m.done_at && m.due_on < today).length;
      const next = p.milestones.filter(m => !m.done_at && m.due_on >= today).map(m => m.due_on).sort()[0];
      return <li key={p.id} className={styles.card} data-family={projectFamily[p.state] ?? "sky"}>
        <div className={styles.cardHead}><strong>{p.title}</strong><span>{states[p.state] ?? p.state}</span></div>
        <small>{p.department} · Lead {p.lead}</small>
        {total ? <>
          <span className={styles.progressTrack} aria-hidden="true"><span style={{ inlineSize: `${Math.round(100 * done / total)}%` }} /></span>
          <small>{done} of {plural(total, "milestone")} done{late ? ` · ${late} past due` : ""}{next ? ` · next due ${next}` : ""}</small>
        </> : <small>No milestones yet</small>}
        <small>{plural(p.references, "reference")}</small>
      </li>;
    })}</ul>
  </figure>;
}

/* ---------- Row 413: campus ecosystem network ---------- */

export type EcosystemData = { departments: { name: string; clubs: number; classes: { section: string; students: number; subjects: number; teachers: string[] }[] }[];
  unlinkedClubs: number; routes: { label: string; stops: number; active: number }[] };
const short = (s: string, n = 14) => s.length > n ? `${s.slice(0, n - 1)}…` : s;
const round = (n: number) => Math.round(n * 10) / 10;

/** Radial network: the college in the middle, departments and bus routes around it, each department's classes and clubs
 * beyond, and the teachers of those classes on the outer ring. The numbered list below holds every node. */
export function EcosystemNetwork({ data, title }: { data: EcosystemData; title: string }) {
  const W = 360, H = 360, cx = W / 2, cy = H / 2;
  const depts = data.departments.slice(0, 12);
  const hubs = [...depts.map(d => ({ kind: "department" as const, name: d.name })), ...data.routes.slice(0, 8).map(r => ({ kind: "route" as const, name: r.label })),
    ...(data.unlinkedClubs ? [{ kind: "clubs" as const, name: "Clubs without a department" }] : [])];
  if (!hubs.length) return null;
  const angle = (i: number, n: number) => -Math.PI / 2 + 2 * Math.PI * (i + .5) / n;
  const at = (a: number, r: number) => ({ x: round(cx + r * Math.cos(a)), y: round(cy + r * Math.sin(a)) });
  const span = 2 * Math.PI / hubs.length;
  const teacherAngles = new Map<string, { key: string; a: number }[]>();
  const outer: { key: string; kind: "class" | "club"; x: number; y: number; hub: { x: number; y: number }; label: string; size: number }[] = [];
  hubs.forEach((h, i) => {
    const a0 = angle(i, hubs.length), hub = at(a0, 70);
    if (h.kind !== "department") {
      if (h.kind === "clubs") outer.push({ key: "unlinked", kind: "club", ...at(a0, 118), hub, label: plural(data.unlinkedClubs, "club"), size: data.unlinkedClubs });
      return;
    }
    const d = depts.find(x => x.name === h.name)!;
    const leaves = [...d.classes.slice(0, 14).map(c => ({ kind: "class" as const, label: c.section, size: c.students, teachers: c.teachers })),
      ...(d.clubs ? [{ kind: "club" as const, label: plural(d.clubs, "club"), size: d.clubs, teachers: [] as string[] }] : [])];
    leaves.forEach((leaf, j) => {
      const a = a0 - span * .4 + span * .8 * (leaves.length === 1 ? .5 : j / (leaves.length - 1));
      const key = `${h.name}|${leaf.kind}|${leaf.label}`;
      outer.push({ key, kind: leaf.kind, ...at(a, 118), hub, label: leaf.label, size: leaf.size });
      for (const t of leaf.teachers) teacherAngles.set(t, [...(teacherAngles.get(t) ?? []), { key, a }]);
    });
  });
  const teachers = [...teacherAngles].map(([name, list]) => ({ name, a: Math.atan2(list.reduce((s, c) => s + Math.sin(c.a), 0), list.reduce((s, c) => s + Math.cos(c.a), 0)), list }))
    .sort((p, q) => p.a - q.a).slice(0, 120);
  const ring = 158, minGap = 2 * Math.PI / Math.max(teachers.length, 1) * .9;
  for (let i = 1; i < teachers.length; i++) if (teachers[i].a - teachers[i - 1].a < minGap) teachers[i].a = teachers[i - 1].a + minGap;
  const classPos = new Map(outer.filter(o => o.kind === "class").map(o => [o.key, o]));
  const maxSize = Math.max(1, ...outer.map(o => o.size));
  const totalClasses = data.departments.reduce((n, d) => n + d.classes.length, 0);
  const allTeachers = new Set(data.departments.flatMap(d => d.classes.flatMap(c => c.teachers))).size;
  const clubCount = data.departments.reduce((n, d) => n + d.clubs, 0) + data.unlinkedClubs;
  const words = `${title}: ${plural(data.departments.length, "department")}, ${plural(totalClasses, "class", "classes")}, ${plural(allTeachers, "teacher")}, ${plural(clubCount, "club")}${data.routes.length ? `, ${plural(data.routes.length, "bus route")}` : ""}.`;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <div className={styles.mapFrame}>
      <svg viewBox={`0 0 ${W} ${H}`} className={styles.ecoSvg} role="img" aria-label={words}>
        {hubs.map((h, i) => { const p = at(angle(i, hubs.length), 70);
          return <line key={`spoke${i}`} x1={cx} y1={cy} x2={p.x} y2={p.y} className={styles.ecoSpoke} data-kind={h.kind} />; })}
        {outer.map(o => <line key={`l${o.key}`} x1={o.hub.x} y1={o.hub.y} x2={o.x} y2={o.y} className={styles.ecoLink} data-kind={o.kind} />)}
        {teachers.map(t => { const p = at(t.a, ring);
          return t.list.map(({ key }) => { const c = classPos.get(key);
            return c ? <line key={`t${t.name}|${key}`} x1={c.x} y1={c.y} x2={p.x} y2={p.y} className={styles.ecoTeach} /> : null; }); })}
        <circle cx={cx} cy={cy} r={25} className={styles.ecoCore} />
        <text x={cx} y={cy} className={styles.ecoCoreText} textAnchor="middle" dy="0.35em">College</text>
        {hubs.map((h, i) => { const p = at(angle(i, hubs.length), 70);
          return <g key={`h${i}`} data-kind={h.kind}>
            {h.kind === "route" ? <rect x={p.x - 7} y={p.y - 7} width={14} height={14} rx={3} className={styles.ecoHub} /> : <circle cx={p.x} cy={p.y} r={9} className={styles.ecoHub} />}
            <text x={p.x} y={p.y + (p.y < cy ? -13 : 19)} textAnchor="middle" className={styles.ecoLabel}>{short(h.name, 11)}</text>
            <title>{h.kind === "route" ? `Bus route ${h.name}` : h.name}</title></g>; })}
        {outer.map(o => <g key={`o${o.key}`} data-kind={o.kind}>
          {o.kind === "club" ? <rect x={o.x - 5} y={o.y - 5} width={10} height={10} transform={`rotate(45 ${o.x} ${o.y})`} className={styles.ecoLeaf} />
            : <circle cx={o.x} cy={o.y} r={3 + 4 * Math.sqrt(o.size / maxSize)} className={styles.ecoLeaf} />}
          <title>{o.kind === "club" ? o.label : `${o.label}: ${plural(o.size, "student")}`}</title></g>)}
        {teachers.map(t => { const p = at(t.a, ring); return <circle key={`p${t.name}`} cx={p.x} cy={p.y} r={2.6} className={styles.ecoTeacher}><title>{t.name}</title></circle>; })}
      </svg>
    </div>
    <p className={styles.key}><span data-kind="department">Department</span><span data-kind="class">Class (bigger = more students)</span>
      <span data-kind="club">Clubs</span><span data-kind="teacher">Teacher</span>{data.routes.length > 0 && <span data-kind="route">Bus route</span>}</p>
    <ul className={styles.textList} aria-label="Campus ecosystem in words">
      {data.departments.map(d => <li key={d.name}><strong>{d.name}</strong>: {d.classes.length ? d.classes.map(c => `${c.section} (${plural(c.students, "student")}, ${plural(c.teachers.length, "teacher")})`).join(", ") : "no classes"}{d.clubs ? ` · ${plural(d.clubs, "club")}` : ""}</li>)}
      {data.unlinkedClubs > 0 && <li><strong>Clubs without a department</strong>: {data.unlinkedClubs}</li>}
      {data.routes.length > 0 && <li><strong>Bus routes</strong>: {data.routes.map(r => `${r.label} (${plural(r.stops, "stop")})`).join(", ")}</li>}
    </ul>
    <p className={styles.note}>{depts.length < data.departments.length || teachers.length < teacherAngles.size ? "The drawing is capped for space; the list has every record. " : ""}
      Lines join each department to its classes and clubs, and each class to the teachers on its subjects.</p>
  </figure>;
}

/* ---------- Row 87: mentor evidence card ---------- */

export type EvidenceSubject = { key: string; course: string; scored: number; max: number; low: boolean };
/** A mentee's published internal marks per subject as bars, beside their weekly attendance line where recorded. */
export function EvidenceCard({ name, subjects, weeks, children }: { name: string; subjects: readonly EvidenceSubject[];
  weeks: readonly { week: string; present: number; recorded: number }[] | null; children?: ReactNode }) {
  const counted = (weeks ?? []).filter(w => w.recorded > 0);
  if (!subjects.length && !counted.length) return null;
  const pct = (a: number, b: number) => `${Math.round(100 * a / b)}%`;
  return <div className={styles.evidence} role="group" aria-label={`Evidence for ${name}`}>
    {subjects.length > 0 && <div className={styles.evidenceMarks}>
      <h4>Published internal marks</h4>
      <ul>{subjects.map(s => <li key={s.key} data-low={s.low || undefined}>
        <span>{s.course}</span>
        <span className={styles.progressTrack} aria-hidden="true"><span style={{ inlineSize: pct(s.scored, s.max) }} /></span>
        <span className={styles.num}>{s.scored} / {s.max}{s.low ? " · Low" : ""}</span>
      </li>)}</ul>
    </div>}
    {counted.length > 0 && <div className={styles.evidenceTrend}>
      <h4>Attendance by week</h4>
      <Sparkline values={counted.map(w => w.present / w.recorded)} label={`${name} weekly attendance: ${counted.map(w => `${attendancePercentage(w.present, w.recorded)}%`).join(", ")}`} />
      <p className={styles.note}>{counted.length === 1 ? `One week recorded: ${attendancePercentage(counted[0].present, counted[0].recorded)}%.`
        : `Latest week ${attendancePercentage(counted.at(-1)!.present, counted.at(-1)!.recorded)}% · ${counted.length} weeks recorded`}</p>
    </div>}
    {children}
  </div>;
}

/* ---------- Row 355: automation rule as a flow ---------- */

/** One stored automation rule drawn as trigger, then its checks, then its action, with how often it has run. */
export function RuleFlow({ trigger, checks, action, outcome }: { trigger: string; checks: readonly string[]; action: string; outcome: string }) {
  // Plain blocks, not list items: the rule card around it is already a list item that pages and tests find by its title.
  return <div className={styles.flow} role="group" aria-label={`Rule flow: when ${trigger}, check ${checks.join(" and ")}, then the action runs`}>
    <div data-node="trigger"><small>When</small><span>{trigger}</span></div>
    <div data-node="check"><small>Checks</small><span>{checks.join(" · ")}</span></div>
    <div data-node="action"><small>Then</small><span>{action}</span><em>{outcome}</em></div>
  </div>;
}

/* ---------- Row 367: experiment card mini chart ---------- */

/** The latest result's first comparison as two short bars, today against the new way, with the numbers printed. */
export function ResultMini({ measure, today, next, unit, better }: { measure: string; today: number | null; next: number | null; unit: string; better: "higher" | "lower" }) {
  if (today === null || next === null) return null;
  const most = Math.max(Math.abs(today), Math.abs(next), 1e-9);
  const show = (v: number) => `${Number.isInteger(v) ? v : v.toFixed(1)}${unit ? ` ${unit}` : ""}`;
  const improved = better === "higher" ? next > today : next < today;
  return <div className={styles.mini} role="group" aria-label={`Last result: ${measure}. Today ${show(today)}, new way ${show(next)}.`}>
    <small>{measure}</small>
    <div><span>Today</span><span className={styles.progressTrack} aria-hidden="true"><span data-tone="today" style={{ inlineSize: `${Math.round(100 * Math.abs(today) / most)}%` }} /></span><b>{show(today)}</b></div>
    <div><span>New way</span><span className={styles.progressTrack} aria-hidden="true"><span data-tone={improved ? "better" : "worse"} style={{ inlineSize: `${Math.round(100 * Math.abs(next) / most)}%` }} /></span><b>{show(next)}</b></div>
  </div>;
}
