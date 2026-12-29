import { minutesClock, twelveHourFormat } from "../../lib/time-format";
import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import type { ClassroomConceptEvidence } from "../../lib/concepts";
import { levelRanges, rubricLevels, type ReportPreview, type RubricMatrixRow, type OutcomeEvidenceCell } from "../../lib/teaching-visuals";
import { subjectHue } from "../../lib/areas";
import { ShortName } from "./short-name";
import styles from "./teaching-charts.module.css";

// Teaching visuals from the Design Bible (p17 Faculty Intelligence OS, p18 Department OS, Boards 03, 06 and 13). Real records only:
// every grid is a real table (or keeps a text version beside it), tints come from tokens.css, and each visual hides when it has no data.

const level = (n: number, max: number) => n > 0 && max > 0 ? Math.max(1, Math.ceil(4 * n / max)) : 0;
const pct = (part: number, whole: number) => whole ? Math.round(100 * part / whole) : 0;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const localDay = (timezone: string) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: timezone });
const minutesOf = (d: Date, timezone: string) => {
  const [h, m] = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone }).format(d).split(":").map(Number);
  return h * 60 + m;
};
/** "9 AM" on the hour, "9:30 AM" otherwise. */
const clock = (minutes: number) => minutesClock(minutes).replace(":00 ", " ");

/** Bible p17 "rubric matrix": criteria down the side, performance levels across. A level's points range is worked out from the
 * criterion's own points; for the teacher each cell also counts submissions at that level on their latest scored version. */
export function RubricMatrix({ rows, counts }: { rows: readonly RubricMatrixRow[]; counts: boolean }) {
  const scored = Math.max(0, ...rows.map(r => r.scored));
  const most = Math.max(0, ...rows.flatMap(r => Object.values(r.counts)));
  const span = (r: [number, number] | null) => !r ? "—" : r[0] === r[1] ? `${r[0]} ${r[0] === 1 ? "point" : "points"}` : `${r[0]}–${r[1]} points`;
  return <div className={styles.figure}>
    <div className={styles.scroll}><table className={styles.matrix} aria-label="Rubric criteria">
      <thead><tr><th scope="col">Criterion</th><th scope="col">Points</th>{rubricLevels.map(l => <th key={l.key} scope="col">{l.label}</th>)}</tr></thead>
      <tbody>{rows.map(r => {
        const ranges = levelRanges(r.points);
        return <tr key={r.id}><th scope="row">{r.name}</th><td className={styles.num}>{r.points}</td>
          {rubricLevels.map(l => {
            const n = r.counts[l.key];
            return <td key={l.key} data-level={counts && scored ? level(n, most) : undefined} data-band={l.key}
              title={counts && scored ? `${r.name}, ${l.label}: ${plural(n, "submission")}` : undefined}>
              <span className={styles.range}>{span(ranges[l.key])}</span>
              {l.key === "full" && r.descriptor && <span className={styles.descriptor}>{r.descriptor}</span>}
              {counts && n > 0 && <strong>{plural(n, "submission")}</strong>}
            </td>;
          })}</tr>;
      })}</tbody>
    </table></div>
    {counts && <p className={styles.note}>{scored ? `${plural(scored, "submission")} scored by criterion so far, counted on the latest version of each score (drafts included). ` : "No submission has been scored by criterion yet. "}
      Strong means 70% or more of the criterion&rsquo;s points, Partial 40% or more.</p>}
  </div>;
}

/** Bible p17 "grading split-pane": the student's work beside the marking form when there is room; one column on phones. */
export function SplitPane({ work, marking }: { work: ReactNode; marking: ReactNode }) {
  return <div className={styles.split}><div className={styles.splitGrid}>
    <div className={styles.pane}>{work}</div>
    <div className={styles.pane} data-side="marking">{marking}</div>
  </div></div>;
}

export type ConceptClass = { offering: string; course: string; section: string; rows: readonly ClassroomConceptEvidence[] };
/** Bible p17 "concept heatmap": concepts of each course down the side, your classes across, tinted by the share of practice
 * answers missed. Uses only the privacy-guarded class evidence: a cell under the learner minimum stays empty. */
export function ConceptHeatmap({ classes, minimum }: { classes: readonly ConceptClass[]; minimum: number }) {
  const courses = [...Map.groupBy(classes, c => c.course)];
  const shown = (r: ClassroomConceptEvidence) => r.answers !== null && r.correct !== null && r.answers > 0;
  if (!classes.some(c => c.rows.some(shown))) return null;
  return <div className={styles.figure}>
    {courses.map(([course, list]) => {
      const concepts = [...new Map(list.flatMap(c => c.rows.map(r => [r.concept_id, r] as const))).values()];
      if (!concepts.length) return null;
      return <div key={course} className={styles.scroll}><table className={styles.heat} aria-label={`${course}: practice answers missed by concept and class`}>
        <thead><tr><th scope="col">{course}</th>{list.map(c => <th key={c.offering} scope="col">{c.section}</th>)}</tr></thead>
        <tbody>{concepts.map(k => <tr key={k.concept_id}><th scope="row">{k.concept}<small>{k.outcome}</small></th>
          {list.map(c => {
            const r = c.rows.find(x => x.concept_id === k.concept_id);
            if (!r || !shown(r)) return <td key={c.offering} data-level={0} title={`${k.concept}, ${c.section}: not shown`}>—</td>;
            const missed = r.answers! - r.correct!, share = pct(missed, r.answers!);
            return <td key={c.offering} data-level={level(share, 100)} data-tone="warn"
              title={`${k.concept}, ${c.section}: ${missed} of ${r.answers} answers missed by ${r.learners} learners`}>{share}% missed</td>;
          })}</tr>)}</tbody>
      </table></div>;
    })}
    <p className={styles.note}>Darker means more practice answers missed. A dash means fewer than {minimum} learners practised that concept in that class, so nothing is shown.</p>
  </div>;
}

export type PlanStep = { id: string; date: string; action: string; attendance: number | null; below: number };
/** Bible p17 "action plan": each agreed action from the proctor diary in date order, with attendance as it stood that day. */
export function ActionPlan({ steps }: { steps: readonly PlanStep[] }) {
  if (!steps.length) return null;
  const points = steps.filter(s => s.attendance !== null);
  const W = 320, H = 64, top = 8, bottom = 56, left = 8, right = 312;
  const x = (i: number) => points.length === 1 ? (left + right) / 2 : left + (right - left) * i / (points.length - 1);
  const y = (v: number) => bottom - (bottom - top) * v / 100;
  return <div className={styles.figure}>
    {points.length > 1 && <svg viewBox={`0 0 ${W} ${H}`} className={styles.svg} role="img"
      aria-label={`Attendance at each meeting: ${points.map(p => `${p.date} ${p.attendance}%`).join(", ")}`}>
      {[0, 50, 100].map(g => <line key={g} x1={left} x2={right} y1={y(g)} y2={y(g)} className={styles.grid} />)}
      <path className={styles.line} d={points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.attendance!).toFixed(1)}`).join("")} />
      {points.map((p, i) => <circle key={p.id} cx={x(i)} cy={y(p.attendance!)} r={3.5} className={styles.dot}><title>{`${p.date}: ${p.attendance}%`}</title></circle>)}
    </svg>}
    <ol className={styles.plan}>{steps.map((s, i) => <li key={s.id} data-latest={i === steps.length - 1 || undefined}>
      <span className={styles.planDate}>{s.date}{i === steps.length - 1 ? " · latest" : ""}</span>
      <p>{s.action}</p>
      <small>{s.attendance === null ? "Attendance not recorded yet" : `Attendance that day ${s.attendance}%`}{s.below ? ` · ${plural(s.below, "subject")} below target` : ""}
        {i < steps.length - 1 ? ` · next meeting ${steps[i + 1].date}` : " · check at the next meeting"}</small>
    </li>)}</ol>
  </div>;
}

/** Bible p17 "report preview": the first rows of the CSV, exactly as the file has them. */
export function ReportPreviewTable({ preview, download }: { preview: ReportPreview; download: string }) {
  if (!preview.rows.length) return null;
  return <div className={styles.figure}>
    <div className={styles.scroll}><table className={styles.preview} aria-label="First rows of your teaching report">
      <thead><tr>{preview.header.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{preview.rows.map((r, i) => <tr key={i}>{r.map((c, j) => j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>)}</tr>)}</tbody>
    </table></div>
    <p className={styles.note}>{preview.total > preview.rows.length ? `First ${preview.rows.length} of ${preview.total} subject rows.` : `All ${plural(preview.total, "subject row")}.`}
      {" "}<a href={download} download>Download the full report</a> to get every row and your workload figures.</p>
  </div>;
}

export type DraftSlot = { id: string; start: Date; finish: Date; label: string; clashes: readonly string[] };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** Bible p18 "timetable conflict grid": draft classes on a weekday x start-time grid; a cell with any clash turns rose. */
export function ConflictGrid({ drafts, timezone }: { drafts: readonly DraftSlot[]; timezone: string }) {
  if (!drafts.length) return null;
  const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: timezone });
  const at = drafts.map(d => ({ ...d, day: WEEKDAYS.indexOf(weekday.format(d.start)), from: minutesOf(d.start, timezone) }));
  const days = [...new Set(at.map(d => d.day))].sort((a, b) => a - b);
  const starts = [...new Set(at.map(d => d.from))].sort((a, b) => a - b);
  const clashing = at.filter(d => d.clashes.length).length;
  return <div className={styles.figure}>
    <div className={styles.scroll}><table className={styles.heat} aria-label="Draft classes by weekday and start time">
      <thead><tr><th scope="col">Starts</th>{days.map(d => <th key={d} scope="col">{WEEKDAYS[d]}</th>)}</tr></thead>
      <tbody>{starts.map(s => <tr key={s}><th scope="row">{clock(s)}</th>{days.map(d => {
        const here = at.filter(x => x.day === d && x.from === s), bad = here.filter(x => x.clashes.length);
        return <td key={d} data-level={here.length ? (bad.length ? 4 : 1) : 0} data-tone={bad.length ? "clash" : undefined}
          title={here.map(x => `${x.label}${x.clashes.length ? `: ${x.clashes.join(", ")}` : ""}`).join("; ") || undefined}>
          {here.length ? (bad.length ? `${bad.length} clash${bad.length === 1 ? "" : "es"}${here.length > bad.length ? ` · ${here.length - bad.length} clear` : ""}` : `${here.length} clear`) : "·"}</td>;
      })}</tr>)}</tbody>
    </table></div>
    <p className={styles.note}>{plural(drafts.length, "draft class", "draft classes")}, {clashing ? `${clashing} with a clash. Rose cells need a new time, teacher or room.` : "none clashing."} Repeats of a weekly series show on the same cell.</p>
  </div>;
}

/** Bible p18 "outcome-evidence matrix": each course outcome against each assessment tagged with it, tinted by the share of
 * students with a published result who reached the attainment line on that assessment. */
export function OutcomeMatrix({ cells, line }: { cells: readonly OutcomeEvidenceCell[]; line: number }) {
  if (!cells.length) return null;
  const outcomes = [...new Set(cells.map(c => c.code))];
  const pieces = [...new Map(cells.map(c => [c.assignment_id, c])).values()].sort((a, b) => +a.deadline - +b.deadline);
  return <div className={styles.figure}>
    <div className={styles.scroll}><table className={styles.heat} aria-label="Outcome evidence by assessment">
      <thead><tr><th scope="col">Outcome</th>{pieces.map(p => <th key={p.assignment_id} scope="col">{p.title}</th>)}</tr></thead>
      <tbody>{outcomes.map(code => <tr key={code}><th scope="row">{code}</th>{pieces.map(p => {
        const c = cells.find(x => x.code === code && x.assignment_id === p.assignment_id);
        if (!c) return <td key={p.assignment_id} data-level={0}>Not tagged</td>;
        if (!c.assessed) return <td key={p.assignment_id} data-level={0}>No published marks</td>;
        const share = pct(c.attained, c.assessed);
        return <td key={p.assignment_id} data-level={level(share, 100)} data-tone={share < 50 ? "warn" : undefined}
          title={`${code} on ${p.title}: ${c.attained} of ${c.assessed} reached ${line}%`}>{share}% · {c.attained} of {c.assessed}</td>;
      })}</tr>)}</tbody>
    </table></div>
    <p className={styles.note}>Each cell: students with a published result on that assessment who scored at least {line}% of its marks. Amber cells are under half.</p>
  </div>;
}

export type CalendarSitting = { id: string; title: string; course: string; start: Date; kind: "internal" | "external"; state: "draft" | "published" | "cancelled" };
/** Bible p19 "calendar": exam sittings on a Monday-first month grid, up to three months from the first month with a sitting
 * that is not over. Each sitting links to its full record in the list below. */
export function ExamCalendar({ sittings, timezone }: { sittings: readonly CalendarSitting[]; timezone: string }) {
  const live = sittings.filter(s => s.state !== "cancelled");
  if (!live.length) return null;
  const day = localDay(timezone), today = day.format(new Date());
  const upcoming = live.filter(s => day.format(s.start) >= today);
  // Months from the next sitting onwards; when every sitting is over, the month of the latest one.
  const anchor = upcoming.length ? upcoming.reduce((a, b) => a.start < b.start ? a : b) : live.reduce((a, b) => a.start > b.start ? a : b);
  const firstMonth = day.format(anchor.start).slice(0, 7);
  const months = [...new Set(live.map(s => day.format(s.start).slice(0, 7)))].filter(m => m >= firstMonth).sort().slice(0, 3);
  const time = twelveHourFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  const monthName = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  return <div className={styles.figure}>
    {months.map(month => {
      const [y, m] = month.split("-").map(Number);
      const count = new Date(Date.UTC(y, m, 0)).getUTCDate(), lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
      const cells = [...Array<null>(lead).fill(null), ...Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`)];
      const inMonth = live.filter(s => day.format(s.start).startsWith(month));
      return <section key={month} className={styles.month} aria-label={`${monthName.format(new Date(`${month}-01T00:00:00Z`))}: ${plural(inMonth.length, "sitting")}`}>
        <h3>{monthName.format(new Date(`${month}-01T00:00:00Z`))}</h3>
        <div className={styles.monthHead} aria-hidden="true">{WEEKDAYS.map(d => <span key={d}>{d}</span>)}</div>
        <div className={styles.monthDays}>{cells.map((d, i) => {
          if (!d) return <span key={`x${i}`} aria-hidden="true" />;
          const here = inMonth.filter(s => day.format(s.start) === d);
          return <div key={d} data-today={d === today || undefined} data-busy={here.length ? "true" : undefined}>
            <span className={styles.dayNumber}>{Number(d.slice(8))}</span>
            {here.map(s => <a key={s.id} href={`#exam-${s.id}`} data-kind={s.kind} data-draft={s.state === "draft" || undefined}
              title={`${s.course} · ${s.title} · ${time.format(s.start)}`}><b>{time.format(s.start)}</b> <span>{s.course}</span></a>)}
          </div>;
        })}</div>
      </section>;
    })}
    <p className={styles.note}>Blue is an exam of the college, pink one of the university. A dashed outline is not published yet. Press one to read it in full below.</p>
  </div>;
}

export type CalendarEntry = { id: string; title: string; /** Its name where space is small. */ short: string; /** Shown under it as long as there is room: who is taught, where. */ lines: readonly string[]; start: Date; finish: Date; kind: string; cancelled: boolean; clash: boolean; href: string;
  group?: string; who?: string };
const MAX_GROUPS = 8;
/** Overlap lanes for one set of entries: each entry gets the first lane that is free by its start. */
function laneFor<T extends { id: string; from: number; to: number }>(list: readonly T[]) {
  const ends: number[] = [];
  const lane = new Map([...list].sort((a, b) => a.from - b.from || a.to - b.to).map(e => {
    let i = ends.findIndex(end => end <= e.from);
    if (i < 0) { i = ends.length; ends.push(0); }
    ends[i] = e.to;
    return [e.id, i] as const;
  }));
  return { lane, count: Math.max(1, ends.length) };
}
/** How many lines these words take where about `letters` fit in one; a word is never broken. */
const linesOf = (text: string, letters: number) => text.split(" ").reduce((at, word) => at.used + word.length + 1 <= letters ? { ...at, used: at.used + word.length + 1 } : { lines: at.lines + 1, used: word.length }, { lines: 0, used: Infinity }).lines;
/** What a block of the week has room for: the name, when it begins, then whole lines about where and who, as far as they fit. In pixels: an hour is 92 high,
 * a line of the name 17.5, any other 15. */
function fit(e: Pick<CalendarEntry, "short" | "lines">, hours: number, lanes: number) {
  const high = hours * 92 - 15, name = Math.max(1, Math.floor(high / 17.5));
  let left = high - Math.min(name, linesOf(e.short, 13 / lanes)) * 17.5 - 15;
  return { name, lines: e.lines.filter(line => (left -= linesOf(line, 16 / lanes) * 15) >= 0) };
}
/** Board 03 "academic day": the timetable as a day or week grid of hours, each class placed at its real start and length.
 *  When the classes belong to several class sections, a row of chips picks one section; on a phone one section always shows
 *  (the reader's own first), and on wider screens "All classes" lays the sections side by side in labelled columns. */
export function DayCalendar({ days, entries, timezone, label, prefer }: { days: readonly string[]; entries: readonly CalendarEntry[]; timezone: string; label: string; prefer?: string }) {
  if (!entries.length) return null;
  const day = localDay(timezone);
  const placed = entries.map(e => ({ ...e, day: day.format(e.start), from: minutesOf(e.start, timezone),
    to: day.format(e.finish) === day.format(e.start) ? Math.max(minutesOf(e.finish, timezone), minutesOf(e.start, timezone) + 15) : 24 * 60 }));
  const first = Math.floor(Math.min(...placed.map(e => e.from)) / 60), last = Math.ceil(Math.max(...placed.map(e => e.to)) / 60);
  const hours = Array.from({ length: Math.max(1, last - first) }, (_, i) => first + i);
  const head = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", timeZone: "UTC" });
  const time = twelveHourFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  const today = day.format(new Date());
  const named = [...new Set(placed.map(e => e.group).filter((g): g is string => Boolean(g)))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const groups = prefer && named.includes(prefer) ? [prefer, ...named.filter(g => g !== prefer)] : named;
  const multi = groups.length > 1 && groups.length <= MAX_GROUPS;
  const g = (e: { group?: string }) => (e.group ? groups.indexOf(e.group) : -1);
  const name = `cal-${days[0]}-${days.length}`;
  const block = (e: (typeof placed)[number], lane: number, lanes: number, glane: number, glanes: number) => { const room = fit(e, (e.to - e.from) / 60, lanes);
    return <Link key={e.id} href={e.href} className={styles.block} data-g={multi ? g(e) : undefined}
      data-hue={subjectHue(e.title)} data-kind={e.kind} data-cancelled={e.cancelled || undefined} data-clash={e.clash || undefined}
      title={[e.title, `${time.format(e.start)} to ${time.format(e.finish)}`, ...e.lines, e.who].filter(Boolean).join(" · ")}
      style={{ "--top": (e.from - first * 60) / 60, "--len": (e.to - e.from) / 60, "--fit": room.name, "--lane": lane, "--lanes": lanes, "--glane": glane, "--glanes": glanes } as CSSProperties}>
      <strong><ShortName short={e.short} full={e.title} /></strong> <small className={styles.blockTime}>{time.format(e.start)}{e.cancelled && <span className="sr-only">, cancelled</span>}</small>
      {room.lines.map(line => <small key={line}> {line}</small>)}
    </Link>; };
  const columns = days.map(d => ({ key: d, head: head.format(new Date(`${d}T00:00:00Z`)), list: placed.filter(e => e.day === d), today: d === today }));
  return <div className={styles.figure} data-multi={multi || undefined}>
    {multi && <div className={styles.picker} role="radiogroup" aria-label="Which class to show">
      <label className={styles.chip} data-all=""><input className={styles.pick} type="radio" name={name} value="all" defaultChecked aria-label="All classes side by side" /><span data-name="All classes" aria-hidden="true" /></label>
      {groups.map((group, i) => <label key={group} className={styles.chip} data-g={i}>
        <input className={styles.pick} type="radio" name={name} value={String(i)} aria-label={`Only ${group}`} /><span data-name={group} aria-hidden="true" /></label>)}
    </div>}
    <div className={styles.scroll} role="region" aria-label={label} tabIndex={0}>
      <div className={styles.calendar} data-days={days.length} style={{ "--cols": columns.length, "--hours": hours.length } as CSSProperties}>
        <span className={styles.corner} aria-hidden="true" />
        {columns.map(c => <span key={c.key} className={styles.calHead} data-head="" data-today={c.today || undefined}>{c.head}</span>)}
        <div className={styles.hours} aria-hidden="true">{hours.map(h => <span key={h}>{clock(h * 60)}</span>)}</div>
        {columns.map(c => {
          const all = laneFor(c.list);
          const per = new Map(groups.map((_, i) => [i, laneFor(c.list.filter(e => g(e) === i))]));
          return <div key={c.key} className={styles.calDay}>{c.list.map(e => {
            const own = per.get(g(e));
            return block(e, all.lane.get(e.id) ?? 0, all.count, own?.lane.get(e.id) ?? 0, own?.count ?? 1);
          })}</div>;
        })}
      </div>
    </div>
    {/* Key words drawn by CSS so they never repeat a status word the page already shows. */}
    {placed.some(e => e.clash || e.cancelled) && <p className={styles.legend} role="img" aria-label="Key: red stripes and an exclamation mark show two classes at the same time; cancelled classes are struck through.">
      {placed.some(e => e.clash) && <span data-mark="clash" data-name="Clash" />}{placed.some(e => e.cancelled) && <span data-mark="cancelled" data-name="Cancelled" />}</p>}
  </div>;
}

export type BoardColumn = { key: string; title: string; family: "sky" | "mint" | "apricot" | "lavender" | "rose"; hint: string;
  cards: readonly { id: string; title: string; meta: string; href: string; progress?: { done: number; of: number; label: string } }[] };
/** Board 06 "assignments" for teachers: every assignment in columns by where it stands, each card opening the assignment. */
export function TeachingBoard({ columns, label }: { columns: readonly BoardColumn[]; label: string }) {
  if (!columns.some(c => c.cards.length)) return null;
  return <div className={styles.board} role="group" aria-label={label}>{columns.map(c => <section key={c.key} className={styles.col} data-family={c.family} aria-label={`${c.title}: ${c.cards.length}`}>
    <h3>{c.title} <span>{c.cards.length}</span></h3>
    {c.cards.length ? <ul>{c.cards.map(card => <li key={card.id}><Link href={card.href}>{card.title}</Link><small>{card.meta}</small>
      {card.progress && card.progress.of > 0 && <span className={styles.meter} title={card.progress.label}><span style={{ inlineSize: `${pct(card.progress.done, card.progress.of)}%` }} /></span>}
      {card.progress && <small>{card.progress.label}</small>}</li>)}</ul> : <p>{c.hint}</p>}
  </section>)}</div>;
}

/** Board 13 "assessment pieces": the question bank as topics x difficulty, with how many questions are tied to an outcome. */
export function BankGrid({ questions }: { questions: readonly { topic: string; difficulty: string | null; aligned: boolean }[] }) {
  if (!questions.length) return null;
  const columns = [["easy", "Easy"], ["medium", "Medium"], ["hard", "Hard"], ["", "Not set"]] as const;
  const topics = [...new Set(questions.map(q => q.topic))].sort((a, b) => a.localeCompare(b)).slice(0, 12);
  const count = (t: string, d: string) => questions.filter(q => q.topic === t && (q.difficulty ?? "") === d).length;
  const most = Math.max(...topics.flatMap(t => columns.map(([d]) => count(t, d))));
  const aligned = questions.filter(q => q.aligned).length;
  return <div className={styles.figure}>
    <div className={styles.scroll}><table className={styles.heat} aria-label="Questions by topic and difficulty">
      <thead><tr><th scope="col">Topic</th>{columns.map(([d, l]) => <th key={d} scope="col">{l}</th>)}</tr></thead>
      <tbody>{topics.map(t => <tr key={t}><th scope="row">{t}</th>{columns.map(([d]) => { const n = count(t, d);
        return <td key={d} data-level={level(n, most)}>{n || "·"}</td>; })}</tr>)}</tbody>
    </table></div>
    <p className={styles.note}>{plural(questions.length, "question")} you can use{topics.length < new Set(questions.map(q => q.topic)).size ? " (first 12 topics shown)" : ""} · {aligned} tied to a course outcome, {questions.length - aligned} not yet.</p>
  </div>;
}
