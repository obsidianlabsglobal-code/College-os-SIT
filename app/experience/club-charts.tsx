import styles from "./club-charts.module.css";

// Club page visuals from the Design Bible (p22), built only from real club project records:
// a milestone board (to come / overdue / done) and a small network of partner clubs.

const dayMonth = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export type BoardMilestone = { id: string; title: string; project: string; projectId: string; due: string; done: boolean };

const DONE_SHOWN = 8;

/** Project Kanban: every milestone of the club's projects in three columns. Overdue means not done and due before today (college time). */
export function MilestoneBoard({ items, today, title = "Milestone board" }: { items: readonly BoardMilestone[]; today: string; title?: string }) {
  if (!items.length) return null;
  const byDue = [...items].sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title));
  const done = byDue.filter(m => m.done).reverse();
  const columns = [
    { key: "todo", title: "To come", family: "sky", cards: byDue.filter(m => !m.done && m.due >= today), empty: "Nothing coming up" },
    { key: "late", title: "Overdue", family: "rose", cards: byDue.filter(m => !m.done && m.due < today), empty: "Nothing overdue" },
    { key: "done", title: "Done", family: "mint", cards: done.slice(0, DONE_SHOWN), empty: "Nothing done yet" },
  ] as const;
  return <div className={styles.boardWrap} role="group" aria-label={title}>
    <h3 className={styles.title}>{title}</h3>
    <div className={styles.board}>{columns.map(c => {
      const total = c.key === "done" ? done.length : c.cards.length;
      return <div key={c.key} className={styles.col} data-family={c.family}>
        <h4>{c.title} <span>{total}</span></h4>
        {c.cards.length ? <ul>{c.cards.map(m => <li key={m.id}>
          <a href={`#project-${m.projectId}`}>{m.title}</a>
          <small>{m.project}</small>
          <small>Due <time dateTime={m.due}>{dayMonth(m.due)}</time></small>
        </li>)}</ul> : <p>{c.empty}</p>}
        {c.key === "done" && done.length > DONE_SHOWN && <p>{plural(done.length - DONE_SHOWN, "older milestone", "older milestones")} also done</p>}
      </div>;
    })}</div>
  </div>;
}

export type Partner = { id: string; name: string; projects: number };

const W = 360, H = 240, CX = W / 2, CY = H / 2, R = 70, MAX_DRAWN = 8;
const short = (name: string, max = 13) => name.length > max ? `${name.slice(0, max - 1).trimEnd()}…` : name;
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join("") || "?";

/** Collaboration graph: this club in the middle, partner clubs around it, one line each, labelled with the number of shared projects. */
export function CollaborationGraph({ club, partners, title = "Clubs we work with" }: { club: string; partners: readonly Partner[]; title?: string }) {
  const sorted = [...partners].filter(p => p.projects > 0).sort((a, b) => b.projects - a.projects || a.name.localeCompare(b.name));
  if (!sorted.length) return null;
  const drawn = sorted.slice(0, MAX_DRAWN);
  const total = sorted.reduce((n, p) => n + p.projects, 0);
  const label = `${title}: ${club} shares ${plural(total, "project", "projects")} with ${plural(sorted.length, "club", "clubs")}. `
    + sorted.map(p => `${p.name}, ${plural(p.projects, "project", "projects")}`).join("; ") + ".";
  const nodes = drawn.map((p, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / drawn.length;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    return { ...p, cos, sin, x: CX + R * cos, y: CY + R * sin, lx: CX + (R + 21) * cos, ly: CY + (R + 28) * sin };
  });
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg className={styles.graph} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {nodes.map(n => <line key={`l-${n.id}`} className={styles.edge} x1={CX} y1={CY} x2={n.x} y2={n.y} strokeWidth={1.5 + Math.min(n.projects, 5)} />)}
      {nodes.map(n => { const mx = CX + R * .58 * n.cos, my = CY + R * .58 * n.sin;
        return <g key={`c-${n.id}`} className={styles.count}><circle cx={mx} cy={my} r={10} /><text x={mx} y={my} dy=".35em">{n.projects}</text></g>; })}
      <g className={styles.hub}><circle cx={CX} cy={CY} r={24} /><text x={CX} y={CY} dy=".35em">{initials(club)}</text></g>
      {nodes.map(n => <g key={`n-${n.id}`} className={styles.node}>
        <circle cx={n.x} cy={n.y} r={16} /><text x={n.x} y={n.y} dy=".35em" textAnchor="middle">{initials(n.name)}</text>
        <text className={styles.name} x={n.lx} y={n.ly} dy=".35em" textAnchor={n.cos > .3 ? "start" : n.cos < -.3 ? "end" : "middle"}>{short(n.name)}</text>
      </g>)}
    </svg>
    <ul className={styles.partners}>{sorted.map(p => <li key={p.id}><strong>{p.name}</strong> · {plural(p.projects, "shared project", "shared projects")}</li>)}</ul>
    {sorted.length > MAX_DRAWN && <p className={styles.note}>The picture shows the {MAX_DRAWN} clubs you share the most projects with.</p>}
  </figure>;
}
