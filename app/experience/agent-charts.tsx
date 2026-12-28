import { minutesClock } from "../../lib/time-format";
import type { CSSProperties } from "react";
import styles from "./agent-charts.module.css";
import { Donut, KpiTiles, Meter, MilestoneGantt, WorkloadBars } from "./design-charts";
import type { BarRow, Block, Visual } from "../../lib/aura/agent-visuals";

// Design Bible rows 315-321 and 345: one small set of renderers for AURA agent results (bars, calendar blocks, heatmap,
// matrix, rubric, split view, state graph, Gantt, bracket, network, scenario compare, objectives tree, route card). Each
// draws only figures read back from the result text shown beside it; that text list stays on the page as the full record.

const families = { ok: "mint", warn: "apricot", low: "rose" } as const;
const hhmm = minutesClock;
const isDay = (key: string) => /^\d{4}-\d{2}-\d{2}$/.test(key);
const shown = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(1);

function Figure({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    {children}
    {note && <p className={styles.note}>{note}</p>}
  </figure>;
}

function Bars({ title, rows }: { title: string; rows: readonly BarRow[] }) {
  return <Figure title={title}>
    <ul className={styles.bars}>{rows.map((row, index) => <li key={index}>
      <span className={styles.barLabel}>{row.label}</span>
      <Meter value={row.value} max={row.max} target={row.target} label={`${row.label}: ${row.note}`} family={row.tone ? families[row.tone] : "sky"} decorative />
      <span className={styles.barNote}>{row.note}{row.tone === "low" ? row.value > row.max || (row.target !== undefined && row.value > row.target && row.target < row.max) ? " · over" : " · below" : ""}</span>
    </li>)}</ul>
  </Figure>;
}

function Calendar({ title, days, blocks, locale }: { title: string; days: readonly string[]; blocks: readonly Block[]; locale: string }) {
  const starts = blocks.map(block => block.start), ends = blocks.map(block => block.end ?? block.start + 30);
  const from = Math.floor(Math.min(...starts) / 60) * 60, to = Math.max(from + 120, Math.ceil(Math.max(...ends) / 60) * 60);
  const at = (minutes: number) => `${(100 * (minutes - from) / (to - from)).toFixed(2)}%`;
  const hours = Array.from({ length: (to - from) / 60 + 1 }, (_, index) => from + index * 60);
  const step = hours.length > 9 ? 2 : 1;
  const dayName = (key: string) => isDay(key) ? new Date(`${key}T12:00:00Z`).toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }) : key;
  const tones = [...new Set(blocks.map(block => block.tone))];
  const toneName = { class: "Scheduled", work: "Planned or due", free: "Free", clash: "Clash or exam" } as const;
  return <Figure title={title} note={blocks.some(block => block.end === null) ? "A short mark is a start or due time with no end in the record." : undefined}>
    <div className={styles.calendar}>
      <div className={styles.calHours} aria-hidden="true"><span />
        <span className={styles.calAxis}>{hours.filter((_, index) => index % step === 0).map(hour => <i key={hour} style={{ insetInlineStart: at(hour) }}>{hhmm(hour).replace(":00 ", " ")}</i>)}</span>
      </div>
      <ol className={styles.calLanes}>{days.map(day => <li key={day}>
        <span className={styles.calDay}>{dayName(day)}</span>
        <span className={styles.calTrack}>
          {hours.map(hour => <i key={hour} className={styles.calTick} style={{ insetInlineStart: at(hour) }} aria-hidden="true" />)}
          {blocks.filter(block => block.day === day).map((block, index) => {
            const words = `${block.label}, ${hhmm(block.start)}${block.end !== null ? ` to ${hhmm(block.end)}` : ""}`;
            return <span key={index} className={styles.calBlock} data-tone={block.tone} data-point={block.end === null || undefined} title={words}
              style={{ insetInlineStart: at(block.start), inlineSize: block.end === null ? undefined : `calc(${at(block.end)} - ${at(block.start)})` }}>
              <span>{block.end === null ? "" : block.label}</span><span className="sr-only">{words}</span></span>;
          })}
        </span>
      </li>)}</ol>
      <p className={styles.key}>{tones.map(tone => <span key={tone} data-tone={tone}>{toneName[tone]}</span>)}</p>
    </div>
  </Figure>;
}

function Heat({ title, cells }: { title: string; cells: readonly { label: string; value: number; note: string }[] }) {
  return <Figure title={title} note="Darker means a higher share.">
    <ul className={styles.heat}>{cells.map((cell, index) => <li key={index} style={{ "--level": `${Math.max(6, Math.min(100, cell.value)) * .6}%` } as CSSProperties}>
      <span className={styles.heatLabel}>{cell.label}</span><strong>{shown(cell.value)}%</strong><span className={styles.barNote}>{cell.note}</span>
    </li>)}</ul>
  </Figure>;
}

function Matrix({ title, corner, columns, rows, unit, locale }: { title: string; corner: string; columns: readonly string[]; rows: readonly { label: string; cells: readonly (number | null)[] }[]; unit: string; locale: string }) {
  const max = Math.max(1, ...rows.flatMap(row => row.cells.map(cell => cell ?? 0)));
  const head = (key: string) => isDay(key) ? new Date(`${key}T12:00:00Z`).toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" }) : key;
  return <div className={styles.scroll}><table className={styles.matrix}>
    <caption className={styles.title}>{title}</caption>
    <thead><tr><th scope="col">{corner}</th>{columns.map(column => <th key={column} scope="col">{head(column)}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.label}><th scope="row">{row.label}</th>{row.cells.map((cell, index) =>
      <td key={index} style={{ "--level": `${cell ? 15 + 45 * cell / max : 0}%` } as CSSProperties}>{cell ? `${cell} ${unit}` : "–"}</td>)}</tr>)}</tbody>
  </table></div>;
}

function Rubric({ title, rows }: { title: string; rows: readonly { label: string; score: number | null; max: number }[] }) {
  return <Figure title={title} note="Each square is one point; filled squares are the score you saved.">
    <ul className={styles.rubric}>{rows.map(row => {
      const cells = Math.min(20, Math.ceil(row.max)), filled = row.score === null ? 0 : Math.round(cells * row.score / row.max);
      return <li key={row.label}><span className={styles.barLabel}>{row.label}</span>
        <span className={styles.rubricCells} aria-hidden="true">{Array.from({ length: cells }, (_, index) => <i key={index} data-on={index < filled || undefined} />)}</span>
        <span className={styles.barNote}>{row.score === null ? `Not scored · out of ${row.max}` : `${shown(row.score)} of ${row.max}`}</span></li>;
    })}</ul>
  </Figure>;
}

function Split({ title, rows, lines }: { title: string; rows: readonly BarRow[]; lines: readonly string[] }) {
  return <Figure title={title}>
    <div className={styles.split}>
      <ul className={styles.bars}>{rows.map(row => <li key={row.label}><span className={styles.barLabel}>{row.label}</span>
        <Meter value={row.value} max={row.max} label={row.note} family="lavender" decorative /><span className={styles.barNote}>{row.note}</span></li>)}</ul>
      {lines.length > 0 && <blockquote className={styles.quote}>{lines.map((line, index) => <p key={index}>{line}</p>)}</blockquote>}
    </div>
  </Figure>;
}

function Graph({ title, start, finals, edges }: { title: string; start: string | null; finals: readonly string[]; edges: readonly { from: string; to: string }[] }) {
  const names = [...new Set(edges.flatMap(edge => [edge.from, edge.to]))];
  // Columns by the fewest moves from the first state (or from states nothing leads to).
  const level = new Map<string, number>();
  const roots = start && names.includes(start) ? [start] : names.filter(name => !edges.some(edge => edge.to === name));
  const queue = (roots.length ? roots : names.slice(0, 1)).map(name => { level.set(name, 0); return name; });
  while (queue.length) { const name = queue.shift()!; for (const edge of edges.filter(e => e.from === name && !level.has(e.to))) { level.set(edge.to, level.get(name)! + 1); queue.push(edge.to); } }
  for (const name of names) if (!level.has(name)) level.set(name, Math.max(0, ...level.values()) + 1);
  const columns = Math.max(...level.values()) + 1;
  const rowsOf = new Map<number, string[]>();
  for (const name of names) rowsOf.set(level.get(name)!, [...(rowsOf.get(level.get(name)!) ?? []), name]);
  const tallest = Math.max(...[...rowsOf.values()].map(list => list.length));
  const W = 132, H = 40, gapX = 44, gapY = 18, width = columns * W + (columns - 1) * gapX + 8, height = tallest * H + (tallest - 1) * gapY + 40;
  const pos = (name: string) => { const column = level.get(name)!, list = rowsOf.get(column)!, index = list.indexOf(name);
    const offset = (height - 40 - (list.length * H + (list.length - 1) * gapY)) / 2;
    return { x: 4 + column * (W + gapX), y: 4 + offset + index * (H + gapY) }; };
  const label = (name: string) => name.length > 18 ? `${name.slice(0, 17)}…` : name;
  const words = edges.map(edge => `${edge.from} to ${edge.to}`).join("; ");
  return <Figure title={title} note={`${names.length} states and ${edges.length} moves. Moves that go back are drawn below the states.`}>
    <div className={styles.scroll}><svg className={styles.svg} viewBox={`0 0 ${width} ${height}`} style={{ minInlineSize: `${width}px` }} role="img" aria-label={`${title}. Moves: ${words}.`}>
      <defs><marker id="agent-graph-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0 0L8 4L0 8z" className={styles.arrowHead} /></marker></defs>
      {edges.map((edge, index) => {
        const a = pos(edge.from), b = pos(edge.to);
        const forward = level.get(edge.to)! > level.get(edge.from)!;
        const d = forward ? `M${a.x + W} ${a.y + H / 2}C${a.x + W + gapX / 2} ${a.y + H / 2} ${b.x - gapX / 2} ${b.y + H / 2} ${b.x} ${b.y + H / 2}`
          : `M${a.x + W / 2} ${a.y + H}C${a.x + W / 2} ${height - 6} ${b.x + W / 2} ${height - 6} ${b.x + W / 2} ${b.y + H}`;
        return <path key={index} d={d} className={styles.edge} data-back={!forward || undefined} markerEnd="url(#agent-graph-arrow)" />;
      })}
      {names.map(name => { const p = pos(name);
        return <g key={name} className={styles.node} data-kind={name === start ? "start" : finals.includes(name) ? "final" : undefined}>
          <rect x={p.x} y={p.y} width={W} height={H} rx="10" /><text x={p.x + W / 2} y={p.y + H / 2 + 4} textAnchor="middle">{label(name)}</text></g>; })}
    </svg></div>
    <p className={styles.key}><span data-tone="start">First state</span><span data-tone="final">Final state</span></p>
  </Figure>;
}

function Bracket({ title, rounds }: { title: string; rounds: readonly { label: string; matches: readonly { home: string; away: string; played: boolean }[]; rest?: string }[] }) {
  return <Figure title={title} note="Round robin: every team meets every other. A filled card has a recorded fixture or result.">
    <div className={styles.scroll}><ol className={styles.bracket}>{rounds.map(round => <li key={round.label}>
      <span className={styles.barNote}>{round.label}</span>
      <ul>{round.matches.map((match, index) => <li key={index} data-played={match.played || undefined}><span>{match.home}</span><span>{match.away}</span></li>)}</ul>
      {round.rest && <span className={styles.barNote}>{round.rest} rests</span>}
    </li>)}</ol></div>
  </Figure>;
}

function Network({ title, hubLabel, nodes }: { title: string; hubLabel: string; nodes: readonly { label: string; group: string; links: readonly string[] }[] }) {
  const hubs = [...new Set(nodes.flatMap(node => node.links))].slice(0, 16);
  const left = nodes.slice(0, 16), rows = Math.max(left.length, hubs.length), H = 30, width = 560, height = rows * H + 16;
  const ly = (index: number) => 8 + (rows - left.length) * H / 2 + index * H + H / 2;
  const ry = (index: number) => 8 + (rows - hubs.length) * H / 2 + index * H + H / 2;
  const cut = (text: string, size: number) => text.length > size ? `${text.slice(0, size - 1)}…` : text;
  const groups = [...new Set(left.map(node => node.group))];
  return <Figure title={title} note={`${left.length} on the left, linked to ${hubs.length} ${hubLabel.toLowerCase()} on the right.`}>
    <div className={styles.scroll}><svg className={styles.svg} viewBox={`0 0 ${width} ${height}`} style={{ minInlineSize: `${width}px` }} role="img"
      aria-label={`${title}. ${left.map(node => `${node.label}: ${node.links.join(", ")}`).join("; ")}.`}>
      {left.flatMap((node, index) => node.links.filter(link => hubs.includes(link)).map(link =>
        <path key={`${index}-${link}`} className={styles.link} d={`M196 ${ly(index)}C280 ${ly(index)} 280 ${ry(hubs.indexOf(link))} 364 ${ry(hubs.indexOf(link))}`} />))}
      {left.map((node, index) => <g key={index} className={styles.netNode} data-group={groups.indexOf(node.group) % 3}>
        <circle cx="196" cy={ly(index)} r="5" /><text x="186" y={ly(index) + 4} textAnchor="end">{cut(node.label, 26)}</text></g>)}
      {hubs.map((hub, index) => <g key={hub} className={styles.netHub}>
        <circle cx="364" cy={ry(index)} r="6" /><text x="376" y={ry(index) + 4}>{cut(hub, 26)}</text></g>)}
    </svg></div>
    <p className={styles.key}>{groups.map((group, index) => <span key={group} data-group={index % 3}>{group}</span>)}<span data-tone="hub">{hubLabel}</span></p>
  </Figure>;
}

function Compare({ title, series, rows }: { title: string; series: readonly [string, string]; rows: readonly { label: string; a: number; b: number; max: number; unit: string }[] }) {
  return <Figure title={title}>
    <ul className={styles.compare}>{rows.map(row => <li key={row.label}>
      <span className={styles.barLabel}>{row.label}</span>
      <span className={styles.pair}>
        <Meter value={row.a} max={row.max} label={`${series[0]}: ${shown(row.a)}${row.unit}`} family="sky" decorative />
        <Meter value={row.b} max={row.max} label={`${series[1]}: ${shown(row.b)}${row.unit}`} family="lavender" decorative />
      </span>
      <span className={styles.barNote}>{shown(row.a)}{row.unit} · {shown(row.b)}{row.unit}</span>
    </li>)}</ul>
    <p className={styles.key}><span data-tone="a">{series[0]}</span><span data-tone="b">{series[1]}</span></p>
  </Figure>;
}

function Tree({ title, root, branches }: { title: string; root: string; branches: readonly { label: string; weight: number; leaves: readonly { label: string; value: number; max: number }[] }[] }) {
  return <Figure title={title}>
    <div className={styles.tree}><strong>{root}</strong>
      <ul>{branches.map(branch => <li key={branch.label}>
        <span className={styles.treeHead}><span>{branch.label}</span><Meter value={branch.weight} max={100} label={`weight ${branch.weight}%`} family="lavender" decorative /><span className={styles.barNote}>weight {shown(branch.weight)}%</span></span>
        <ul>{branch.leaves.map(leaf => <li key={leaf.label}><span>{leaf.label}</span><Meter value={leaf.value} max={leaf.max} label={`${leaf.label} ${leaf.value}`} family="sky" decorative /><span className={styles.barNote}>{shown(leaf.value)}</span></li>)}</ul>
      </li>)}</ul>
    </div>
  </Figure>;
}

function Route({ title, route, direction, stop, offset, departures, running }: Extract<Visual, { kind: "route" }>) {
  return <Figure title={title}>
    <div className={styles.route}>
      <p><strong>{route}</strong> <span className={styles.barNote}>{direction}</span></p>
      <ol className={styles.line}>
        <li>Route start</li>
        {stop && <li data-mine="">Your stop: {stop}{offset !== null ? ` · about ${offset} min after departure` : ""}</li>}
        <li>{direction === "To college" ? "College" : "Route end"}</li>
      </ol>
      {running && <p className={styles.barNote}>Running now · {running}</p>}
      {departures.length > 0 && <ul className={styles.chips}>{departures.map((departure, index) => <li key={index}>
        <strong>{hhmm(departure.time)}</strong>{offset !== null && stop ? <span> · at your stop about {hhmm(departure.time + offset)}</span> : null}
        <span className={styles.barNote}> · {departure.label}</span></li>)}</ul>}
    </div>
  </Figure>;
}

export function AgentVisual({ visual, today, locale }: { visual: Visual; today: string; locale: string }) {
  switch (visual.kind) {
    case "bars": return <Bars title={visual.title} rows={visual.rows} />;
    case "stack": {
      const palette = ["sky", "lavender", "apricot", "mint", "rose"] as const;
      return <WorkloadBars title={visual.title} rows={visual.rows.map((row, index) => ({ key: `${index}`, name: row.label,
        parts: row.parts.map((value, part) => ({ label: visual.keys[part], value, family: palette[part % palette.length] })) }))} />;
    }
    case "calendar": return <Calendar title={visual.title} days={visual.days} blocks={visual.blocks} locale={locale} />;
    case "heat": return <Heat title={visual.title} cells={visual.cells} />;
    case "matrix": return <Matrix {...visual} locale={locale} />;
    case "rubric": return <Rubric title={visual.title} rows={visual.rows} />;
    case "split": return <Split title={visual.title} rows={visual.rows} lines={visual.lines} />;
    case "graph": return <Graph title={visual.title} start={visual.start} finals={visual.finals} edges={visual.edges} />;
    case "gantt": return <MilestoneGantt title={visual.title} items={visual.items} today={today} />;
    case "bracket": return <Bracket title={visual.title} rounds={visual.rounds} />;
    case "network": return <Network title={visual.title} hubLabel={visual.hubLabel} nodes={visual.nodes} />;
    case "compare": return <Compare title={visual.title} series={visual.series} rows={visual.rows} />;
    case "tree": return <Tree title={visual.title} root={visual.root} branches={visual.branches} />;
    case "route": return <Route {...visual} />;
    case "donut": return <Donut title={visual.title} parts={visual.parts} unit={visual.unit} />;
    case "tiles": return <Figure title={visual.title}><KpiTiles items={visual.tiles.map(tile => ({ label: tile.label, value: tile.value, family: "sky" }))} label={visual.title} /></Figure>;
  }
}

/** The charts of one agent result, under the result summary. Nothing renders when the result carries no figures. */
export function AgentCharts({ visuals, today, locale }: { visuals: readonly Visual[]; today: string; locale: string }) {
  if (!visuals.length) return null;
  return <div className={`panel stack ${styles.panel}`}>
    <h3>At a glance</h3>
    <p className="meta">Drawn from the records listed below; the list stays the full answer.</p>
    {visuals.map((visual, index) => <AgentVisual key={index} visual={visual} today={today} locale={locale} />)}
  </div>;
}
