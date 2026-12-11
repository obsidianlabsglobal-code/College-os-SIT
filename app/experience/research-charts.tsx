import styles from "./research-charts.module.css";

// Research visuals from the Design Bible, on real records only: the principal's portfolio matrix (row 128, p19) and a teacher's
// research network (row 92, p17). Each one draws nothing when there is no data, shows its exact figures as visible text, and
// says in a sentence underneath what it shows.

const round = (n: number) => Math.round(n * 10) / 10;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export type PortfolioCount = { department_id: string; department: string; state: string; projects: number };

/** Portfolio matrix: one row per department, one column per project state, the number of projects in each cell (darker = more). */
export function PortfolioMatrix({ counts, states, title }: { counts: readonly PortfolioCount[]; states: readonly { key: string; label: string }[]; title: string }) {
  const shown = counts.filter(c => c.projects > 0 && states.some(s => s.key === c.state));
  if (!shown.length) return null;
  const departments = [...new Map(shown.map(c => [c.department_id, c.department]))];
  const at = (department: string, state: string) => shown.find(c => c.department_id === department && c.state === state)?.projects ?? 0;
  const max = Math.max(...shown.map(c => c.projects));
  const total = shown.reduce((n, c) => n + c.projects, 0);
  const rowTotal = (department: string) => states.reduce((n, s) => n + at(department, s.key), 0);
  const busiest = departments.map(([id, name]) => ({ name, n: rowTotal(id) })).sort((a, b) => b.n - a.n)[0];
  return <figure className={styles.figure}>
    <div className={styles.scroll} role="region" aria-label={title} tabIndex={0}>
      <table className={styles.matrix}>
        <caption className={styles.title}>{title}</caption>
        <thead><tr><th scope="col">Department</th>{states.map(s => <th key={s.key} scope="col">{s.label}</th>)}<th scope="col">Total</th></tr></thead>
        <tbody>{departments.map(([id, name]) => <tr key={id}>
          <th scope="row">{name}</th>
          {states.map(s => {
            const n = at(id, s.key);
            return <td key={s.key} data-level={n ? Math.ceil(4 * n / max) : 0} title={`${name}, ${s.label.toLowerCase()}: ${plural(n, "project")}`}>{n}</td>;
          })}
          <td data-total>{rowTotal(id)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className={styles.note}>{plural(total, "project")} across {plural(departments.length, "department")}. Darker cells hold more projects.
      {departments.length > 1 && ` Most in ${busiest.name} (${busiest.n}).`}</p>
  </figure>;
}

export type Collaborator = { id: string; name: string; shared_by_me: number; shared_with_me: number };

const items = (n: number) => plural(n, "item");
function sharing(p: Collaborator) {
  if (p.shared_by_me && p.shared_with_me) return `you share ${items(p.shared_by_me)} with them and they share ${items(p.shared_with_me)} with you`;
  return p.shared_by_me ? `you share ${items(p.shared_by_me)} with them` : `they share ${items(p.shared_with_me)} with you`;
}

/** Research network: you in the middle, each colleague you share work with around you. One line for the items you share with
 * them (sky) and one for the items they share with you (mint), each with its count. Nodes are numbered to match the list below. */
export function ResearchNetwork({ people, title }: { people: readonly Collaborator[]; title: string }) {
  const active = people.filter(p => p.shared_by_me > 0 || p.shared_with_me > 0);
  if (!active.length) return null;
  const drawn = active.slice(0, 10);
  const W = 320, H = 230, cx = W / 2, cy = H / 2, rx = 118, ry = 86;
  const place = (i: number) => {
    const angle = -Math.PI / 2 + 2 * Math.PI * i / drawn.length;
    return { x: round(cx + rx * Math.cos(angle)), y: round(cy + ry * Math.sin(angle)) };
  };
  const width = (n: number) => 1.5 + 0.6 * Math.min(n, 5);
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.net} role="img"
      aria-label={`${title}: you and ${plural(active.length, "colleague")}. ${active.map(p => `${p.name}: ${sharing(p)}`).join("; ")}.`}>
      {drawn.map((p, i) => {
        const { x, y } = place(i);
        const length = Math.hypot(x - cx, y - cy), nx = -(y - cy) / length, ny = (x - cx) / length;
        const both = p.shared_by_me > 0 && p.shared_with_me > 0;
        const lines = [
          { kind: "mine", n: p.shared_by_me, side: both ? -1 : 0, text: `You share ${items(p.shared_by_me)} with ${p.name}` },
          { kind: "theirs", n: p.shared_with_me, side: both ? 1 : 0, text: `${p.name} shares ${items(p.shared_with_me)} with you` },
        ].filter(line => line.n > 0);
        return <g key={p.id}>{lines.map(line => {
          const ox = round(nx * 3 * line.side), oy = round(ny * 3 * line.side);
          const lx = round(cx + (x - cx) * 0.55 + nx * 8 * line.side), ly = round(cy + (y - cy) * 0.55 + ny * 8 * line.side);
          return <g key={line.kind} data-kind={line.kind}>
            <line x1={cx + ox} y1={cy + oy} x2={x + ox} y2={y + oy} className={styles.link} style={{ strokeWidth: width(line.n) }}><title>{line.text}</title></line>
            <circle cx={lx} cy={ly} r={7.5} className={styles.badge} />
            <text x={lx} y={ly} className={styles.count}>{line.n}</text>
          </g>;
        })}</g>;
      })}
      {drawn.map((p, i) => {
        const { x, y } = place(i);
        return <g key={p.id}><circle cx={x} cy={y} r={10} className={styles.person}><title>{`${i + 1}. ${p.name}: ${sharing(p)}`}</title></circle>
          <text x={x} y={y} className={styles.number}>{i + 1}</text></g>;
      })}
      <circle cx={cx} cy={cy} r={16} className={styles.you} />
      <text x={cx} y={cy} className={styles.youText}>You</text>
    </svg>
    <p className={styles.key}><span data-kind="mine">Items you share with them</span><span data-kind="theirs">Items they share with you</span></p>
    <ol className={styles.people}>{active.map(p => <li key={p.id}><strong>{p.name}</strong><span>: {sharing(p)}</span></li>)}</ol>
    <p className={styles.note}>{active.length > drawn.length ? `The drawing shows the ${drawn.length} colleagues you share most with. ` : ""}
      Counts are items shared right now. A thicker line means more items.</p>
  </figure>;
}
