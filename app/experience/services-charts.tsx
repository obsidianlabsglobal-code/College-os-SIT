import { attendancePercentage } from "../../lib/attendance-math";
import { twelveHourFormat } from "../../lib/time-format";
import type { ReactNode } from "react";
import styles from "./services-charts.module.css";

// Services lane visuals (Design Bible rows 58, 63, 70, 141, 155, 162/312, 163, 248, 249, 253, 282, 283, 284, 289). Server-rendered,
// real records only, colour always paired with words, and every SVG has a text version on the page (the list or table beside it).

const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…` : text;
const fmtPct = (value: number) => `${Math.round(value)}%`;

/** Row 284: what a confirmed draft changes on a record that already exists, side by side. */
export function ApprovalDiff({ rows, note }: { rows: readonly { label: string; before: string; after: string }[]; note?: string }) {
  if (!rows.length) return null;
  return <figure className={styles.diff}>
    <figcaption className={styles.title}>What changes when you confirm</figcaption>
    <div className={styles.diffHead} aria-hidden="true"><span /><span>Now</span><span>After you confirm</span></div>
    <dl className={styles.diffRows}>{rows.map(row => <div key={row.label} className={styles.diffRow}>
      <dt>{row.label}</dt>
      <dd data-side="before"><span className={styles.diffSide}>Now</span><span className={styles.diffText}>{row.before}</span></dd>
      <dd data-side="after" data-same={row.before === row.after || undefined}><span className={styles.diffSide}>After you confirm</span>
        <span className={styles.diffText}>{row.after}</span>{row.before === row.after && <span className={styles.diffSame}>No change</span>}</dd>
    </div>)}</dl>
    {note && <p className={styles.note}>{note}</p>}
  </figure>;
}

/** Row 282: the sources behind one answer, in a drawer that opens on demand. */
export function SourceDrawer({ sources, label = "Where this answer came from" }: { sources: readonly { name: string; lines?: number; detail?: string; href?: string }[]; label?: string }) {
  if (!sources.length) return null;
  return <details className={styles.drawer}>
    <summary>{label} <span className={styles.count}>{sources.length} {sources.length === 1 ? "source" : "sources"}</span></summary>
    <ul>{sources.map((source, index) => <li key={`${source.name}-${index}`}>
      <strong>{source.href ? <a href={source.href}>{source.name}</a> : source.name}</strong>
      {(source.lines !== undefined || source.detail) && <span className={styles.drawerMeta}>
        {source.lines !== undefined ? `${source.lines} ${source.lines === 1 ? "line" : "lines"} of this answer` : ""}{source.lines !== undefined && source.detail ? " · " : ""}{source.detail}</span>}
    </li>)}</ul>
  </details>;
}

export type Moment = { at: Date; text: string; detail?: string; tone?: "done" | "wait" | "stop" };

/** Rows 58 and 283: recorded moments as a dated timeline (oldest first). Times are the records' own timestamps. */
export function MomentTimeline({ moments, label, timezone, locale }: { moments: readonly Moment[]; label: string; timezone: string; locale: string }) {
  if (!moments.length) return null;
  const time = twelveHourFormat(locale, { dateStyle: "medium", timeStyle: "medium", timeZone: timezone });
  return <ol className={`items nx-timeline ${styles.moments}`} aria-label={label}>{moments.map((moment, index) => <li key={index} data-tone={moment.tone}>
    <span className={styles.momentText}>{moment.text}</span>
    <time dateTime={moment.at.toISOString()} className={styles.momentTime}>{time.format(moment.at)}</time>
    {moment.detail && <span className={styles.momentDetail}>{moment.detail}</span>}
  </li>)}</ol>;
}

/** Row 289: pass rate of each stored evaluation run, oldest to newest. */
export function PassRateTrend({ runs, title, timezone, locale }: { runs: readonly { id: string; at: Date; passed: number; cases: number }[]; title: string; timezone: string; locale: string }) {
  const shown = [...runs].filter(run => run.cases > 0).sort((a, b) => a.at.getTime() - b.at.getTime());
  if (shown.length < 2) return null;
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: timezone });
  const W = 320, H = 130, top = 12, bottom = 104, left = 36, right = 310;
  const x = (i: number) => left + (right - left) * i / (shown.length - 1);
  const y = (v: number) => bottom - (bottom - top) * v / 100;
  const values = shown.map(run => 100 * run.passed / run.cases);
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
  const words = shown.map((run, i) => `${day.format(run.at)} ${run.passed} of ${run.cases} (${fmtPct(values[i])})`).join(", ");
  const change = values.at(-1)! - values[0];
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} role="img" aria-label={`${title}, oldest first: ${words}.`}>
      {[0, 50, 100].map(g => <g key={g}><line x1={left} x2={right} y1={y(g)} y2={y(g)} className={styles.grid} />
        <text x={left - 6} y={y(g) + 4} textAnchor="end" className={styles.axis}>{g}%</text></g>)}
      <path d={line} className={styles.line} />
      {shown.map((run, i) => <circle key={run.id} cx={x(i)} cy={y(values[i])} r={i === shown.length - 1 ? 4.5 : 3.5}
        className={run.passed === run.cases ? styles.dot : styles.dotLow}><title>{`${day.format(run.at)}: ${run.passed} of ${run.cases} passed`}</title></circle>)}
      <text x={left} y={H - 4} className={styles.axis}>{day.format(shown[0].at)}</text>
      <text x={right} y={H - 4} textAnchor="end" className={styles.axis}>{day.format(shown.at(-1)!.at)}</text>
    </svg>
    <p className={styles.note}>{shown.length} runs. Latest {fmtPct(values.at(-1)!)} passed{change === 0 ? ", the same as the first run shown" : `, ${Math.abs(Math.round(change))} points ${change > 0 ? "higher" : "lower"} than the first run shown`}. A hollow dot means every case passed.</p>
  </figure>;
}

export type GraphState = { key: string; label: string; tone?: "done" | "stop" };

/** Rows 162 and 312: the states a record can be in, in columns, and the moves allowed from each column to the next, with the
 *  current state lit. Labels are painted from data-label (as in StepFlow), so the record's own status tag stays its one status text;
 *  the whole graph is described in words for screen readers. */
export function StateGraph({ columns, current, title }: { columns: readonly (readonly GraphState[])[]; current: string; title: string }) {
  const all = columns.flat();
  const now = all.find(state => state.key === current);
  const moves = columns.slice(0, -1).flatMap((column, index) => column.flatMap(from => columns[index + 1].map(to => `${from.label} can move to ${to.label}`)));
  return <div className={styles.flow} role="img" aria-label={`${title}. ${moves.join("; ")}. Now: ${now?.label ?? "unknown"}.`}>
    {columns.map((column, index) => <div key={index} className={styles.flowStep}>
      {index > 0 && <svg viewBox="0 0 24 40" className={styles.flowLink} preserveAspectRatio="none" aria-hidden="true">
        {column.map((to, n) => { const y = column.length === 1 ? 20 : 8 + 24 * n / (column.length - 1);
          return <path key={to.key} d={`M0 20C12 20 12 ${y} 22 ${y}`} data-next={columns[index - 1].some(from => from.key === current) || undefined} />; })}
      </svg>}
      <div className={styles.flowColumn}>{column.map(state => <span key={state.key} className={styles.flowNode} data-label={state.label}
        data-current={state.key === current || undefined} data-tone={state.tone} />)}</div>
    </div>)}
  </div>;
}

/** Row 163: how long a request has waited against the 48-hour review mark, and when review started and it closed. */
export function ReviewClock({ submitted, started, closed, reviewing, now, targetHours }: { submitted: Date; started: Date | null; closed: Date | null; reviewing: boolean; now: Date; targetHours: number | null }) {
  const end = closed ?? now;
  const hours = (date: Date) => Math.max(0, (date.getTime() - submitted.getTime()) / 3_600_000);
  const span = Math.max(hours(end), targetHours ?? 0, 1) * 1.08;
  const W = 320, left = 4, right = 316, y = 22;
  const x = (h: number) => left + (right - left) * Math.min(h, span) / span;
  const waited = started ? hours(started) : hours(end);
  const late = targetHours !== null && waited > targetHours;
  const say = (h: number) => h < 1 ? "under an hour" : h < 48 ? `${Math.round(h)} ${Math.round(h) === 1 ? "hour" : "hours"}` : `${(h / 24).toFixed(1)} days`;
  // A request moved on before its steps were recorded has no start time: say so rather than guess.
  const unknown = !started && (reviewing || !!closed);
  const words = `${started ? `Review started after ${say(hours(started))}` : unknown ? "Review start time not recorded" : `Not under review yet, waiting ${say(hours(end))}`}${closed ? `; closed after ${say(hours(closed))}` : !reviewing && !started ? "" : `; open for ${say(hours(end))}`}${targetHours !== null && !unknown ? `; review mark ${targetHours} hours, ${late ? "missed" : started ? "met" : "not reached yet"}` : ""}`;
  return <figure className={styles.clock}>
    <svg viewBox={`0 0 ${W} 40`} className={styles.svg} role="img" aria-label={`Waiting time: ${words}.`}>
      <rect x={left} y={y - 4} width={right - left} height={8} rx={4} className={styles.track} />
      {!unknown && <rect x={left} y={y - 4} width={Math.max(4, x(waited) - left)} height={8} rx={4} className={late ? styles.barLate : styles.bar} />}
      {started && <rect x={x(hours(started))} y={y - 4} width={Math.max(2, x(hours(end)) - x(hours(started)))} height={8} rx={4} className={styles.barWork} />}
      {targetHours !== null && <g className={styles.mark}><line x1={x(targetHours)} x2={x(targetHours)} y1={6} y2={36} />
        <text x={x(targetHours) > 190 ? x(targetHours) - 4 : x(targetHours) + 4} y={10} textAnchor={x(targetHours) > 190 ? "end" : "start"}>{targetHours} h review mark</text></g>}
    </svg>
    <figcaption className={styles.note}>{words.charAt(0).toUpperCase() + words.slice(1)}.</figcaption>
  </figure>;
}

/** Row 63: one numbered step of a guided form. The fields inside keep their own labels. */
export function GuidedStep({ step, of, title, children }: { step: number; of: number; title: string; children?: ReactNode }) {
  return <div className={styles.guided} data-last={step === of || undefined}>
    <span className={styles.guidedNumber} aria-hidden="true">{step}</span>
    <div className={styles.guidedBody}><p className={styles.guidedTitle}>Step {step} of {of} · {title}</p>{children}</div>
  </div>;
}

/** Row 141: present out of recorded classes per week (what the guardian is already shown, grouped by week). */
export function WeekBars({ weeks, title }: { weeks: readonly { key: string; label: string; present: number; recorded: number }[]; title: string }) {
  const shown = weeks.filter(week => week.recorded > 0);
  if (shown.length < 2) return null;
  const words = shown.map(week => `week of ${week.label}: ${week.present} of ${week.recorded}`).join(", ");
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ol className={styles.weekBars} role="img" aria-label={`${title}: ${words}.`}>{shown.map(week => {
      const pct = 100 * week.present / week.recorded;
      return <li key={week.key} title={`Week of ${week.label}: present in ${week.present} of ${week.recorded}`}>
        <span className={styles.weekCol}><span style={{ blockSize: `${Math.max(pct, 3)}%` }} /></span>
        <b>{attendancePercentage(week.present, week.recorded)}%</b><small>{week.label}</small>
      </li>;
    })}</ol>
    <p className={styles.note}>Each bar is one week: the share of recorded classes the student was present in.</p>
  </figure>;
}

/** Row 70: skill goals on a time line, with when evidence was linked. */
export function SkillTimeline({ skills, timezone, locale }: { skills: readonly { key: string; skill: string; added: Date | null; linked: Date | null }[]; timezone: string; locale: string }) {
  const dated = skills.filter(s => s.added || s.linked);
  if (!dated.length) return null;
  const times = dated.flatMap(s => [s.added, s.linked]).filter((d): d is Date => !!d).map(d => d.getTime());
  const min = Math.min(...times), max = Math.max(...times, min + 86_400_000);
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: timezone });
  const rowH = 26, left = 104, right = 312, top = 8, W = 320, H = top + dated.length * rowH + 22;
  const x = (d: Date) => left + (right - left) * (d.getTime() - min) / (max - min);
  const words = dated.map(s => `${s.skill}: added ${s.added ? day.format(s.added) : "date not recorded"}${s.linked ? `, evidence linked ${day.format(s.linked)}` : ", no evidence linked"}`).join("; ");
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>Your skills over time</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} role="img" aria-label={`Your skills over time: ${words}.`}>
      {dated.map((s, i) => {
        const cy = top + i * rowH + rowH / 2;
        return <g key={s.key}>
          <text x={0} y={cy + 4} className={styles.rowLabel}>{clip(s.skill, 14)}</text>
          <line x1={left} x2={right} y1={cy} y2={cy} className={styles.grid} />
          {s.added && s.linked && <line x1={x(s.added)} x2={x(s.linked)} y1={cy} y2={cy} className={styles.span} />}
          {s.added && <circle cx={x(s.added)} cy={cy} r={4} className={styles.dot}><title>{`${s.skill}: added ${day.format(s.added)}`}</title></circle>}
          {s.linked && <rect x={x(s.linked) - 4} y={cy - 4} width={8} height={8} rx={1.5} className={styles.evidence} transform={`rotate(45 ${x(s.linked)} ${cy})`}>
            <title>{`${s.skill}: evidence linked ${day.format(s.linked)}`}</title></rect>}
        </g>;
      })}
      <text x={left} y={H - 4} className={styles.axis}>{day.format(new Date(min))}</text>
      <text x={right} y={H - 4} textAnchor="end" className={styles.axis}>{day.format(new Date(max))}</text>
    </svg>
    <p className={styles.key}><span data-tone="ring">Skill added</span><span data-tone="diamond">Evidence linked</span></p>
  </figure>;
}

/** Row 248: skills against what backs them, as a grid of filled and empty dots with the count written in each cell. */
export function SkillMatrix({ columns, rows, title }: { columns: readonly string[]; rows: readonly { skill: string; cells: readonly number[] }[]; title: string }) {
  if (!rows.length) return null;
  return <div className={styles.matrixScroll}>
    <table className={styles.matrix}>
      <caption className={styles.title}>{title}</caption>
      <thead><tr><th scope="col">Skill</th>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.skill}><th scope="row">{row.skill}</th>
        {row.cells.map((count, index) => <td key={index} data-filled={count > 0 || undefined}><span className={styles.cellDot} aria-hidden="true" />{count > 0 ? count : "None"}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

export type RoadStop = { key: string; kind: string; label: string; when?: string; state: "done" | "now" | "next" };

/** Row 249: a skill's path from the goal to the records that build it, left to right. */
export function Roadmap({ stops, title }: { stops: readonly RoadStop[]; title: string }) {
  if (stops.length < 2) return null;
  const word = { done: "done", now: "you are here", next: "to do" } as const;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <ol className={styles.road} aria-label={`${title}: ${stops.map(stop => `${stop.kind} ${stop.label}${stop.when ? `, ${stop.when}` : ""}, ${word[stop.state]}`).join("; ")}`}>
      {stops.map(stop => <li key={stop.key} data-state={stop.state}>
        <span className={styles.roadDot} aria-hidden="true" />
        <small>{stop.kind}</small><strong>{stop.label}</strong>{stop.when && <small>{stop.when}</small>}<small className={styles.roadState}>{word[stop.state]}</small>
      </li>)}
    </ol>
  </figure>;
}

export type NetworkLink = { key: string; name: string; kind: string; state: "joined" | "invited" | "approved" | "requested" | "open" };

/** Row 253: the people and teams connected to you only because both sides opted in, around you. */
export function OptInNetwork({ links, title }: { links: readonly NetworkLink[]; title: string }) {
  if (!links.length) return null;
  const shown = links.slice(0, 12);
  const W = 320, H = 240, cx = W / 2, cy = H / 2, r = 88, rx = 62; // narrower than tall, so 12 px names fit at the sides
  const stateWord = { joined: "joined", invited: "invited you", approved: "paired by the office", requested: "you asked", open: "you can join" } as const;
  return <figure className={styles.figure}>
    <figcaption className={styles.title}>{title}</figcaption>
    <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} style={{ maxInlineSize: "30rem" }} role="img"
      aria-label={`${title}: ${shown.map(link => `${link.kind} ${link.name}, ${stateWord[link.state]}`).join("; ")}.`}>
      {shown.map((link, i) => {
        const angle = -Math.PI / 2 + 2 * Math.PI * i / shown.length;
        const x = cx + rx * Math.cos(angle), y = cy + r * Math.sin(angle);
        const anchor = Math.abs(Math.cos(angle)) < 0.3 ? "middle" : Math.cos(angle) > 0 ? "start" : "end";
        const tx = x + (anchor === "start" ? 10 : anchor === "end" ? -10 : 0), ty = y + (anchor === "middle" ? (Math.sin(angle) > 0 ? 20 : -12) : 4);
        return <g key={link.key} className={styles.peer} data-state={link.state}>
          <line x1={cx} y1={cy} x2={x} y2={y} />
          <circle cx={x} cy={y} r={7}><title>{`${link.kind} ${link.name}: ${stateWord[link.state]}`}</title></circle>
          <text x={tx} y={ty} textAnchor={anchor}>{clip(link.name, 13)}</text>
        </g>;
      })}
      <circle cx={cx} cy={cy} r={18} className={styles.me} />
      <text x={cx} y={cy + 4} textAnchor="middle" className={styles.meText}>You</text>
    </svg>
    <p className={styles.key}><span data-tone="solid">Joined or paired</span><span data-tone="ring">Invited, asked or open to join</span></p>
  </figure>;
}

/** Row 155: a draft rendered the way the finished document reads, with its state written across the top. */
export function TemplatePreview({ college, heading, body, stamp, tone, footer }: { college: string; heading: string; body: string; stamp: string; tone: "draft" | "final" | "void"; footer?: string }) {
  return <figure className={styles.paper} data-tone={tone}>
    <header><span className={styles.paperCollege}>{college}</span><span className={styles.paperState}>{stamp}</span></header>
    <p className={styles.paperTitle}>{heading}</p>
    <div className={styles.paperBody}>{body}</div>
    {footer && <figcaption className={styles.paperFoot}>{footer}</figcaption>}
  </figure>;
}

/** Row 137: the order a guardian link is verified in (lib/guardian.ts linkStateSql). StepFlow paints it; the state text stays. */
export const verificationSteps = ["Started", "Student confirmed", "Guardian accepted", "Identity checked", "Sharing allowed"] as const;
const stepOf: Record<string, number> = { waiting_for_student: 1, waiting_for_guardian: 2, waiting_for_check: 3, active: 4, paused: 4 };
export const verificationStep = (state: string): number | null => stepOf[state] ?? null;

/** Row 137: the verification steps as pills that wrap on a phone. Painted from data-label, like StepFlow, so the link's state
 *  sentence beside it stays the one piece of status text. */
export function VerificationStepper({ current, done }: { current: number; done?: boolean }) {
  return <ol className={styles.stepper} aria-hidden="true">{verificationSteps.map((label, index) =>
    <li key={label} data-step={index < current || (done && index === current) ? "done" : index === current ? "current" : "next"}><span data-label={label} /></li>)}</ol>;
}

/** Row 139: a receipt for a change that took effect, as label and value pairs. */
export function Receipt({ title, rows }: { title: string; rows: readonly (readonly [string, string])[] }) {
  return <section className={styles.receipt} aria-label={title}>
    <p className={styles.receiptTitle}>{title}</p>
    <dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
  </section>;
}
