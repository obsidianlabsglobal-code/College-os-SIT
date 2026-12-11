import styles from "./leadership-charts.module.css";

// Leadership visuals from the Design Bible (p13, p18-19, p36-38): permission matrix, SLA ageing, evidence matrix, scenario split
// view, impact lens and the innovation lab's river, funnel, constellation and loop. Real records only: each one draws nothing
// without data, says its figures in words for screen readers, and keeps a visible text version beside the picture.

const round = (n: number) => Math.round(n * 10) / 10;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const tones = ["sky", "lavender", "mint", "apricot", "rose"] as const;

// ---------------------------------------------------------------- Row 5: permission matrix

export type MatrixPermission = { area: string; label: string; roles: readonly string[] };

/** Role-by-permission grid: one row per permission, one column per role, a filled dot where the code lets that role do it. */
export function PermissionMatrix({ roles, permissions, title }: { roles: readonly { key: string; label: string }[]; permissions: readonly MatrixPermission[]; title: string }) {
  if (!permissions.length) return null;
  const areas = [...new Set(permissions.map(p => p.area))];
  return <figure className={styles.figure}>
    <div className={styles.scroll} role="region" aria-label={title} tabIndex={0}>
      <table className={styles.matrix}>
        <caption className={styles.title}>{title}</caption>
        <thead><tr><th scope="col">What</th>{roles.map(r => <th key={r.key} scope="col">{r.label}</th>)}</tr></thead>
        {areas.map(area => <tbody key={area}>
          <tr className={styles.area}><th scope="rowgroup" colSpan={roles.length + 1}>{area}</th></tr>
          {permissions.filter(p => p.area === area).map(p => <tr key={p.label}>
            <th scope="row">{p.label}</th>
            {roles.map(r => { const yes = p.roles.includes(r.key);
              return <td key={r.key} data-yes={yes ? "" : undefined}><span className={styles.dot} aria-hidden="true" />{yes ? "Yes" : "No"}</td>; })}
          </tr>)}
        </tbody>)}
      </table>
    </div>
    <p className={styles.note}>Read only. Each row comes from the rule the app enforces; a filled dot means that role can do it. Lent office duties add to this for one person.</p>
  </figure>;
}

// ---------------------------------------------------------------- Row 112: SLA ageing

export type AgeingBucket = { label: string; ours: number; theirs: number };

/** Waiting-time buckets: how long open items have waited, split by who they wait on. */
export function AgeingBars({ buckets, title, ours, theirs }: { buckets: readonly AgeingBucket[]; title: string; ours: string; theirs: string }) {
  const total = buckets.reduce((n, b) => n + b.ours + b.theirs, 0);
  if (!total) return null;
  const most = Math.max(...buckets.map(b => b.ours + b.theirs));
  const oldest = [...buckets].reverse().find(b => b.ours + b.theirs > 0);
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ol className={styles.bars} role="img" aria-label={`${title}: ${buckets.map(b => `${b.label}: ${b.ours} ${ours.toLowerCase()}, ${b.theirs} ${theirs.toLowerCase()}`).join("; ")}`}>
      {buckets.map(b => <li key={b.label}>
        <span className={styles.barName}>{b.label}</span>
        <span className={styles.track}>
          {b.ours > 0 && <span className={styles.seg} data-tone="apricot" style={{ inlineSize: `${100 * b.ours / most}%` }} />}
          {b.theirs > 0 && <span className={styles.seg} data-tone="sky" style={{ inlineSize: `${100 * b.theirs / most}%` }} />}
        </span>
        <span className={styles.barValue}>{b.ours + b.theirs}</span>
      </li>)}
    </ol>
    <p className={styles.key}><span data-tone="apricot">{ours}</span><span data-tone="sky">{theirs}</span></p>
    <ul className={styles.facts}>{buckets.filter(b => b.ours + b.theirs).map(b => <li key={b.label}><strong>{b.label}</strong>: {b.ours} {ours.toLowerCase()}, {b.theirs} {theirs.toLowerCase()}</li>)}</ul>
    <p className={styles.note}>{plural(total, "item")} waiting now. The oldest have waited {oldest?.label.toLowerCase()}.</p>
  </figure>;
}

// ---------------------------------------------------------------- Row 133: evidence matrix

export type EvidenceCell = { approved: number; total: number };

/** Criteria by department: each cell is how many evidence items are approved with their record still approved, out of all filed. */
export function EvidenceMatrix({ criteria, columns, cell, title }: { criteria: readonly { key: string; label: string }[]; columns: readonly string[];
  cell: (criterion: string, column: string) => EvidenceCell; title: string }) {
  if (!criteria.length || !columns.length) return null;
  const covered = criteria.filter(c => columns.some(col => cell(c.key, col).approved > 0)).length;
  return <figure className={styles.figure}>
    <div className={styles.scroll} role="region" aria-label={title} tabIndex={0}>
      <table className={styles.heat}>
        <caption className={styles.title}>{title}</caption>
        <thead><tr><th scope="col">Criterion</th>{columns.map(c => <th key={c} scope="col">{c}</th>)}</tr></thead>
        <tbody>{criteria.map(c => <tr key={c.key}><th scope="row">{c.label}</th>
          {columns.map(col => { const v = cell(c.key, col);
            const level = v.total === 0 ? "none" : v.approved === 0 ? "gap" : v.approved === v.total ? "full" : "part";
            return <td key={col} data-level={level}>{v.total ? `${v.approved}/${v.total}` : "—"}</td>; })}
        </tr>)}</tbody>
      </table>
    </div>
    <p className={styles.key}><span data-tone="mint">All approved</span><span data-tone="sky">Some approved</span><span data-tone="apricot">Filed, none approved yet</span><span data-tone="track">Nothing filed</span></p>
    <p className={styles.note}>{covered} of {plural(criteria.length, "criterion", "criteria")} have approved evidence. Each cell reads approved items out of all items filed.</p>
  </figure>;
}

// ---------------------------------------------------------------- Rows 332 and 134: now compared with proposed

export type SplitRow = { key: string; label: string; now: number; proposed: number; nowText?: string; proposedText?: string; max?: number };

/** Split view: for each row, today's value above the proposed value on the same scale. */
export function SplitBars({ rows, title, nowLabel, proposedLabel, note }: { rows: readonly SplitRow[]; title: string; nowLabel: string; proposedLabel: string; note?: string }) {
  if (!rows.length) return null;
  const top = Math.max(1, ...rows.map(r => r.max ?? Math.max(Math.abs(r.now), Math.abs(r.proposed))));
  const width = (r: SplitRow, n: number) => `${Math.min(100, 100 * Math.abs(n) / (r.max ?? top))}%`;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.split} role="img" aria-label={`${title}: ${rows.map(r => `${r.label}: ${nowLabel.toLowerCase()} ${r.nowText ?? r.now}, ${proposedLabel.toLowerCase()} ${r.proposedText ?? r.proposed}`).join("; ")}`}>
      {rows.map(r => <li key={r.key}>
        <span className={styles.splitName}>{r.label}</span>
        <span className={styles.pair}>
          <span className={styles.track}><span className={styles.seg} data-tone="now" style={{ inlineSize: width(r, r.now) }} /></span>
          <span className={styles.barValue}>{r.nowText ?? r.now}</span>
          <span className={styles.track}><span className={styles.seg} data-tone={r.proposed > r.now ? "apricot" : "mint"} style={{ inlineSize: width(r, r.proposed) }} /></span>
          <span className={styles.barValue}>{r.proposedText ?? r.proposed}</span>
        </span>
      </li>)}
    </ul>
    <p className={styles.key}><span data-tone="now">{nowLabel}</span><span data-tone="apricot">{proposedLabel}, higher</span><span data-tone="mint">{proposedLabel}, same or lower</span></p>
    {note && <p className={styles.note}>{note}</p>}
  </figure>;
}

// ---------------------------------------------------------------- Row 331: impact lens

export type LensSpoke = { label: string; value: string; tone: "move" | "clash" | "calm" };

/** Impact lens: the proposed change in the middle, everything it touches around it. Clashes are dashed and rose. */
export function ImpactLens({ center, detail, spokes, title }: { center: string; detail: string; spokes: readonly LensSpoke[]; title: string }) {
  if (!spokes.length) return null;
  const W = 340, H = 250, cx = W / 2, cy = H / 2, rx = 122, ry = 88;
  const drawn = spokes.slice(0, 10);
  const at = (i: number) => { const a = -Math.PI / 2 + 2 * Math.PI * i / drawn.length; return { x: round(cx + rx * Math.cos(a)), y: round(cy + ry * Math.sin(a)) }; };
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} role="img" aria-label={`${title}: ${center}. ${spokes.map(s => `${s.label}: ${s.value}`).join("; ")}.`}>
      <ellipse cx={cx} cy={cy} rx={rx} ry={ry} className={styles.lensRing} />
      <ellipse cx={cx} cy={cy} rx={rx * .55} ry={ry * .55} className={styles.lensRing} />
      {drawn.map((s, i) => { const p = at(i);
        return <line key={i} x1={cx} y1={cy} x2={p.x} y2={p.y} className={styles.spoke} data-tone={s.tone} />; })}
      {drawn.map((s, i) => { const p = at(i);
        return <g key={i}><circle cx={p.x} cy={p.y} r={12} className={styles.lensNode} data-tone={s.tone}><title>{`${s.label}: ${s.value}`}</title></circle>
          <text x={p.x} y={p.y} className={styles.nodeNumber}>{i + 1}</text></g>; })}
      <circle cx={cx} cy={cy} r={30} className={styles.lensCore} />
      <text x={cx} y={cy} className={styles.coreText}>Change</text>
    </svg>
    <p className={styles.lensCenter}><strong>{center}</strong> <span>{detail}</span></p>
    <ol className={styles.numbered}>{spokes.map((s, i) => <li key={i} data-tone={s.tone}><strong>{s.label}</strong>: {s.value}</li>)}</ol>
    <p className={styles.key}><span data-tone="sky">Moves</span><span data-tone="rose">Clash</span><span data-tone="track">No clash</span></p>
  </figure>;
}

// ---------------------------------------------------------------- Innovation lab (rows 323-337)

export type Flow = { from: string; to: string; value: number; strong?: number };

/** River: bands from each node on the left to each node on the right, as thick as their value; the bright core is `strong`. */
export function River({ flows, title, note, strongLabel }: { flows: readonly Flow[]; title: string; note: string; strongLabel?: string }) {
  const shown = flows.filter(f => f.value > 0);
  if (!shown.length) return null;
  const left = [...new Set(shown.map(f => f.from))], right = [...new Set(shown.map(f => f.to))];
  const sumOf = (side: "from" | "to", name: string) => shown.filter(f => f[side] === name).reduce((n, f) => n + f.value, 0);
  const total = shown.reduce((n, f) => n + f.value, 0);
  const W = 360, H = 220, gap = 12, bar = 8;
  const k = (H - gap * (Math.max(left.length, right.length) - 1)) / total;
  const tops = (names: string[], side: "from" | "to") => { let y = 0; return new Map(names.map(n => { const top = y; y += sumOf(side, n) * k + gap; return [n, top]; })); };
  const leftTop = tops(left, "from"), rightTop = tops(right, "to");
  const outUsed = new Map<string, number>(), inUsed = new Map<string, number>();
  const bands = shown.map(f => {
    const t = Math.max(1, f.value * k), y0 = leftTop.get(f.from)! + (outUsed.get(f.from) ?? 0), y1 = rightTop.get(f.to)! + (inUsed.get(f.to) ?? 0);
    outUsed.set(f.from, (outUsed.get(f.from) ?? 0) + f.value * k); inUsed.set(f.to, (inUsed.get(f.to) ?? 0) + f.value * k);
    const band = (h: number) => `M${bar} ${round(y0)} C${W / 2} ${round(y0)} ${W / 2} ${round(y1)} ${W - bar} ${round(y1)} L${W - bar} ${round(y1 + h)} C${W / 2} ${round(y1 + h)} ${W / 2} ${round(y0 + h)} ${bar} ${round(y0 + h)} Z`;
    return { f, d: band(t), core: f.strong ? band(Math.max(1, f.strong * k)) : null, tone: tones[left.indexOf(f.from) % tones.length] };
  });
  const words = (f: Flow) => `${f.from} to ${f.to}: ${f.value}${f.strong !== undefined && strongLabel ? `, ${f.strong} ${strongLabel.toLowerCase()}` : ""}`;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`-2 -6 ${W + 4} ${H + 12}`} className={styles.svg} role="img" aria-label={`${title}: ${shown.map(words).join("; ")}.`}>
      {bands.map(b => <g key={`${b.f.from}|${b.f.to}`} data-tone={b.tone}>
        <path d={b.d} className={styles.band}><title>{words(b.f)}</title></path>
        {b.core && <path d={b.core} className={styles.core} />}
      </g>)}
      {left.map((n, i) => <g key={n} data-tone={tones[i % tones.length]}>
        <rect x={0} y={round(leftTop.get(n)!)} width={bar} height={round(Math.max(1, sumOf("from", n) * k))} rx={2} className={styles.node} />
        <text x={bar + 4} y={round(leftTop.get(n)! + Math.max(1, sumOf("from", n) * k) / 2)} className={styles.flowLabel}>{n} · {sumOf("from", n)}</text>
      </g>)}
      {right.map(n => <g key={n}>
        <rect x={W - bar} y={round(rightTop.get(n)!)} width={bar} height={round(Math.max(1, sumOf("to", n) * k))} rx={2} className={styles.nodeRight} />
        <text x={W - bar - 4} y={round(rightTop.get(n)! + Math.max(1, sumOf("to", n) * k) / 2)} textAnchor="end" className={styles.flowLabel}>{n} · {sumOf("to", n)}</text>
      </g>)}
    </svg>
    {strongLabel && <p className={styles.key}><span data-tone="sky">All</span><span data-tone="core">{strongLabel}</span></p>}
    <ul className={styles.facts}>{shown.map(f => <li key={`${f.from}|${f.to}`}>{words(f)}</li>)}</ul>
    <p className={styles.note}>{note}</p>
  </figure>;
}

/** Funnel: stages that narrow; the biggest drop is marked as the bottleneck. */
export function Funnel({ stages, title, note }: { stages: readonly { label: string; value: number }[]; title: string; note: string }) {
  if (!stages.length || !stages[0].value) return null;
  const top = Math.max(...stages.map(s => s.value));
  const drops = stages.map((s, i) => i ? Math.max(0, stages[i - 1].value - s.value) : 0);
  const worst = Math.max(...drops), at = worst ? drops.indexOf(worst) : -1;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ol className={styles.funnel} role="img" aria-label={`${title}: ${stages.map((s, i) => `${s.label} ${s.value}${i ? `, ${drops[i]} stopped before this step` : ""}`).join("; ")}.`}>
      {stages.map((s, i) => <li key={s.label} data-worst={i === at ? "" : undefined}>
        <span className={styles.barName}>{s.label}</span>
        <span className={styles.funnelTrack}><span className={styles.funnelBar} style={{ inlineSize: `${Math.max(1.5, 100 * s.value / top)}%` }} /></span>
        <span className={styles.barValue}>{s.value}</span>
        {i > 0 && <span className={styles.drop}>{drops[i] ? `${drops[i]} stopped before this step${i === at ? " · biggest drop" : ""}` : "No drop"}
          {stages[i - 1].value ? ` · ${round(100 * s.value / stages[i - 1].value)}% carried on` : ""}</span>}
      </li>)}
    </ol>
    <p className={styles.note}>{note}</p>
  </figure>;
}

export type NetNode = { id: string; label: string; group: string };
export type NetLink = { from: string; to: string; value: number; detail: string };

/** Constellation: numbered points around an ellipse, coloured by group, joined by lines as thick as their value. */
export function Constellation({ nodes, links, title, note }: { nodes: readonly NetNode[]; links: readonly NetLink[]; title: string; note: string }) {
  if (!nodes.length) return null;
  const drawn = nodes.slice(0, 18), index = new Map(drawn.map((n, i) => [n.id, i])), number = new Map(nodes.map((n, i) => [n.id, i + 1]));
  const groups = [...new Set(nodes.map(n => n.group))];
  const W = 340, H = 240, cx = W / 2, cy = H / 2, rx = 140, ry = 98;
  const at = (i: number) => { const a = -Math.PI / 2 + 2 * Math.PI * i / drawn.length; return { x: round(cx + rx * Math.cos(a)), y: round(cy + ry * Math.sin(a)) }; };
  const most = Math.max(1, ...links.map(l => l.value));
  const lines = links.filter(l => index.has(l.from) && index.has(l.to));
  const degree = (id: string) => links.filter(l => l.from === id || l.to === id).length;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} role="img"
      aria-label={`${title}: ${plural(nodes.length, "point")} and ${plural(links.length, "link")}. ${links.slice(0, 20).map(l => `${number.get(l.from)} and ${number.get(l.to)}: ${l.detail}`).join("; ")}.`}>
      {lines.map((l, i) => { const a = at(index.get(l.from)!), b = at(index.get(l.to)!);
        return <path key={i} d={`M${a.x} ${a.y} Q${round((a.x + b.x) / 2 * .6 + cx * .4)} ${round((a.y + b.y) / 2 * .6 + cy * .4)} ${b.x} ${b.y}`} className={styles.netLink}
          style={{ strokeWidth: round(1 + 3.5 * l.value / most) }}><title>{`${number.get(l.from)} and ${number.get(l.to)}: ${l.detail}`}</title></path>; })}
      {drawn.map((n, i) => { const p = at(i);
        return <g key={n.id} data-tone={tones[groups.indexOf(n.group) % tones.length]}>
          <circle cx={p.x} cy={p.y} r={10 + Math.min(4, degree(n.id))} className={styles.netNode}><title>{`${i + 1}. ${n.label}`}</title></circle>
          <text x={p.x} y={p.y} className={styles.nodeNumber}>{i + 1}</text></g>; })}
    </svg>
    <p className={styles.key}>{groups.map((g, i) => <span key={g} data-tone={tones[i % tones.length]}>{g}</span>)}</p>
    <ol className={styles.numbered}>{nodes.map(n => <li key={n.id}><strong>{n.label}</strong>{degree(n.id) ? `: ${plural(degree(n.id), "link")}` : ": no link yet"}</li>)}</ol>
    <p className={styles.note}>{nodes.length > drawn.length ? `The drawing shows the first ${drawn.length} points; the list has all ${nodes.length}. ` : ""}{note}</p>
  </figure>;
}

/** Loop: three to five steps around a circle, each arrow leading to the next and the last back to the first. */
export function Loop({ steps, title, note }: { steps: readonly { label: string; value: string }[]; title: string; note: string }) {
  if (steps.length < 3) return null;
  const W = 340, H = 236, cx = W / 2, cy = H / 2, rx = 112, ry = 74;
  const at = (i: number) => { const a = -Math.PI / 2 + 2 * Math.PI * i / steps.length; return { x: round(cx + rx * Math.cos(a)), y: round(cy + ry * Math.sin(a)) }; };
  const arc = (i: number) => {
    const a0 = -Math.PI / 2 + 2 * Math.PI * (i + .22) / steps.length, a1 = -Math.PI / 2 + 2 * Math.PI * (i + .78) / steps.length;
    return `M${round(cx + rx * Math.cos(a0))} ${round(cy + ry * Math.sin(a0))} A${rx} ${ry} 0 0 1 ${round(cx + rx * Math.cos(a1))} ${round(cy + ry * Math.sin(a1))}`;
  };
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} role="img" aria-label={`${title}: ${steps.map((s, i) => `${i + 1}. ${s.label}: ${s.value}`).join("; ")}; then back to the start.`}>
      <defs><marker id="leadership-loop-arrow" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0 0 L8 4 L0 8 Z" className={styles.arrowHead} /></marker></defs>
      {steps.map((_, i) => <path key={i} d={arc(i)} className={styles.loopArc} markerEnd="url(#leadership-loop-arrow)" />)}
      {steps.map((s, i) => { const p = at(i);
        return <g key={s.label} data-tone={tones[i % tones.length]}>
          <rect x={p.x - 52} y={p.y - 17} width={104} height={34} rx={10} className={styles.loopNode} />
          <text x={p.x} y={p.y} className={styles.loopText}>{i + 1}. {s.label}</text></g>; })}
    </svg>
    <ol className={styles.numbered}>{steps.map(s => <li key={s.label}><strong>{s.label}</strong>: {s.value}</li>)}</ol>
    <p className={styles.note}>{note}</p>
  </figure>;
}

export type Pair = { measure: string; better: "higher" | "lower"; today: number | null; next: number | null; unit: string };

/** Today compared with the new way, one pair of bars per measure on that measure's own scale. Measures without numbers are left out. */
export function ComparePairs({ pairs, title }: { pairs: readonly Pair[]; title: string }) {
  const shown = pairs.filter(p => p.today !== null || p.next !== null);
  if (!shown.length) return null;
  const text = (n: number | null, unit: string) => n === null ? "Not measurable yet" : `${round(n)}${unit === "%" ? "%" : unit ? ` ${unit}` : ""}`;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ul className={styles.split} role="img" aria-label={`${title}: ${shown.map(p => `${p.measure}: today ${text(p.today, p.unit)}, new way ${text(p.next, p.unit)}`).join("; ")}.`}>
      {shown.map(p => { const max = p.unit === "%" ? 100 : Math.max(1, Math.abs(p.today ?? 0), Math.abs(p.next ?? 0));
        const w = (n: number | null) => `${n === null ? 0 : Math.min(100, 100 * Math.abs(n) / max)}%`;
        const wins = p.today !== null && p.next !== null && p.today !== p.next && (p.better === "higher" ? p.next > p.today : p.next < p.today);
        return <li key={p.measure}>
          <span className={styles.splitName}>{p.measure} <span className={styles.better}>{p.better === "higher" ? "Higher is better" : "Lower is better"}</span></span>
          <span className={styles.pair}>
            <span className={styles.track}><span className={styles.seg} data-tone="now" style={{ inlineSize: w(p.today) }} /></span>
            <span className={styles.barValue}>{text(p.today, p.unit)}</span>
            <span className={styles.track}><span className={styles.seg} data-tone={wins ? "mint" : "sky"} style={{ inlineSize: w(p.next) }} /></span>
            <span className={styles.barValue}>{text(p.next, p.unit)}</span>
          </span>
        </li>; })}
    </ul>
    <p className={styles.key}><span data-tone="now">Today</span><span data-tone="sky">New way</span><span data-tone="mint">New way, better on this measure</span></p>
  </figure>;
}
