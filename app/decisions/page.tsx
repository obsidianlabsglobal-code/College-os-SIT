import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { supportCutoffScenario, thresholdScenario } from "../../lib/department";
import { ATTAIN_PERCENT } from "../../lib/outcomes";
import { timetableAssumptions, timetableScenario, timetableScenarioOptions, type TimetableScenario } from "../../lib/timetable-scenario";
import { viewerLocale } from "../../lib/locale-format";

const shifts: [number, string][] = [[-1440, "One day earlier"], [-120, "2 hours earlier"], [-60, "1 hour earlier"], [-30, "30 minutes earlier"], [0, "Same time"],
  [30, "30 minutes later"], [60, "1 hour later"], [120, "2 hours later"], [1440, "One day later"]];

export default async function Decisions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "principal") notFound();
  const proposed = Number(params.threshold ?? 75);
  const cutoff = Number(params.cutoff ?? 50);
  const [rows, support] = await Promise.all([thresholdScenario(current, proposed).then(r => r ?? []), supportCutoffScenario(current, cutoff).then(r => r ?? [])]);
  const query = workspaceQuery(current);
  // LE-018: the timetable scenario runs once a course and section is chosen; an invalid choice shows a plain message.
  const options = await timetableScenarioOptions(current);
  const move = { offering: params.tt_offering, room: params.tt_room || undefined, shift: Number(params.tt_shift ?? 0) };
  let timetable: TimetableScenario | null = null, timetableError: string | null = null;
  if (move.offering) {
    try { timetable = await timetableScenario(current, move); if (!timetable) timetableError = "Choose a course and section and a room from the lists."; }
    catch { timetableError = "Choose a different room, a time shift in 15-minute steps, or both."; }
  }
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const clash = (r: TimetableScenario["classes"][number]) => [r.room_clash, r.section_clash && "the section has another class or sitting",
    r.teacher_clash && "the teacher is busy", r.students_clashing > 0 && `${r.students_clashing} student${r.students_clashing === 1 ? " has" : "s have"} another class`].filter(Boolean).join("; ") || "No clash";
  const current_ = rows[0]?.current ?? null;
  return <Chrome user={user} current={current} section="/decisions">
    <PageHeader title="Decision simulation" parent={{ href: `/?${query}`, label: "Workspace" }}
      context="Compare proposed changes with current rules on the same records before deciding. Nothing here changes any record." />
    <section className="panel stack" aria-labelledby="scenario-title">
      <h2 id="scenario-title">Attendance minimum scenario</h2>
      <p className="meta">Assumptions: each student’s rate so far from each class’s latest attendance record; no future classes. Absences inside an approved exception are left out, as for student eligibility. The proposal replaces every scheme minimum. {current_ === null ? "No attendance policy is approved yet." : rows.some(r => r.scheme_rule) ? "Approved minimums include scheme rules; each section is compared with its own." : `The approved minimum is ${current_}%.`}</p>
      <form method="get" className="row" aria-label="Scenario">
        {[...new URLSearchParams(query)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="cutoff" value={cutoff} />
        <label>Proposed minimum (%)<input name="threshold" type="number" min={1} max={100} defaultValue={proposed} required /></label>
        <button className="button secondary">Compare</button>
      </form>
      {rows.length ? <><ul className="items only-phone">{rows.map(r => <li key={`${r.course}|${r.section}`} className="stack"><strong>{r.course} · {r.section}</strong>
        <span className="meta">{r.measured} with records · below approved {r.below_current ?? "—"} · below proposed {r.below_proposed}</span></li>)}</ul>
      <div className="table-scroll only-laptop" role="region" aria-label="Scenario results" tabIndex={0}><table>
        <thead><tr><th scope="col">Course · section</th><th scope="col">Students with records</th><th scope="col">Below approved</th><th scope="col">Below proposed ({proposed}%)</th></tr></thead>
        <tbody>{rows.map(r => <tr key={`${r.course}|${r.section}`}><th scope="row">{r.course} · {r.section}</th><td>{r.measured}</td>
          <td>{r.below_current ?? "—"}</td><td>{r.below_proposed}</td></tr>)}</tbody>
      </table></div></> : <p>No attendance has been recorded yet.</p>}
    </section>
    <section className="panel stack" aria-labelledby="support-title">
      <h2 id="support-title">Extra support cut-off scenario</h2>
      <p className="meta">Assumptions: each student’s average of their latest published results in the course so far; unpublished marks and future assessments are not counted. The current line is the {ATTAIN_PERCENT}% outcome attainment rule.</p>
      <form method="get" className="row" aria-label="Support scenario">
        {[...new URLSearchParams(query)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="threshold" value={proposed} />
        <label>Proposed cut-off (%)<input name="cutoff" type="number" min={1} max={100} defaultValue={cutoff} required /></label>
        <button className="button secondary">Compare</button>
      </form>
      {support.length ? <><ul className="items only-phone">{support.map(r => <li key={`${r.course}|${r.section}`} className="stack"><strong>{r.course} · {r.section}</strong>
        <span className="meta">{r.assessed} with results · below {ATTAIN_PERCENT}% {r.below_line} · below proposed {r.below_proposed}</span></li>)}</ul>
      <div className="table-scroll only-laptop" role="region" aria-label="Support scenario results" tabIndex={0}><table>
        <thead><tr><th scope="col">Course · section</th><th scope="col">Students with results</th><th scope="col">Below {ATTAIN_PERCENT}%</th><th scope="col">Below proposed ({cutoff}%)</th></tr></thead>
        <tbody>{support.map(r => <tr key={`${r.course}|${r.section}`}><th scope="row">{r.course} · {r.section}</th><td>{r.assessed}</td>
          <td>{r.below_line}</td><td>{r.below_proposed}</td></tr>)}</tbody>
      </table></div></> : <p>No results have been published yet.</p>}
    </section>
    <section className="panel stack" aria-labelledby="timetable-title">
      <h2 id="timetable-title">Room or time change scenario</h2>
      <p className="meta">Compare moving one course section&apos;s upcoming classes to another room or time before asking the office to change the timetable.</p>
      <ul className="meta">{timetableAssumptions.map(a => <li key={a}>{a}</li>)}</ul>
      <form method="get" className="stack" aria-label="Timetable scenario">
        {[...new URLSearchParams(query)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="threshold" value={proposed} /><input type="hidden" name="cutoff" value={cutoff} />
        <label>Course and section<select name="tt_offering" required defaultValue={move.offering ?? ""}><option value="" disabled>Choose</option>
          {options.offerings.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
        <label>Move to room<select name="tt_room" defaultValue={move.room ?? ""}><option value="">Keep the current rooms</option>
          {options.rooms.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}</select></label>
        <label>Time<select name="tt_shift" defaultValue={String(move.shift)}>{shifts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <div><button className="button secondary">Compare</button></div>
      </form>
      {timetableError && <p className="error" role="alert">{timetableError}</p>}
      {timetable && <div className="stack" role="region" aria-label="Timetable scenario results">
        <dl className="metrics">
          <div><dt>Upcoming classes moved</dt><dd>{timetable.classes.length}</dd></div>
          <div><dt>Classes with a clash</dt><dd>{timetable.clashing_classes}</dd></div>
          <div><dt>Students whose classes move</dt><dd>{timetable.students_affected}</dd></div>
          <div><dt>Seat shortfall</dt><dd>{timetable.room === null ? "Rooms unchanged" : timetable.capacity === null ? "Seats unknown" : timetable.shortfall}</dd></div>
        </dl>
        <p className="meta">{timetable.course} · {timetable.section} · {timetable.enrolled} enrolled{timetable.room ? ` · ${timetable.room}${timetable.capacity === null ? " (no recorded seats)" : ` seats ${timetable.capacity}`}` : ""}</p>
        {timetable.classes.length ? <>
          <ul className="items only-phone">{timetable.classes.map(r => <li key={r.id} className="stack"><strong>{when.format(r.start)} → {when.format(r.new_start)}</strong>
            <span className="meta">{r.room} → {r.new_room}</span><span className={clash(r) === "No clash" ? "tag" : "tag tag-attention"}>{clash(r)}</span></li>)}</ul>
          <div className="table-scroll only-laptop"><table aria-label="Moved classes">
            <thead><tr><th scope="col">Now</th><th scope="col">Proposed</th><th scope="col">Room now</th><th scope="col">Proposed room</th><th scope="col">Clashes</th></tr></thead>
            <tbody>{timetable.classes.map(r => <tr key={r.id}><td>{when.format(r.start)}</td><td>{when.format(r.new_start)}</td><td>{r.room}</td><td>{r.new_room}</td><td>{clash(r)}</td></tr>)}</tbody>
          </table></div>
        </> : <p>This course section has no upcoming published classes to move.</p>}
      </div>}
    </section>
  </Chrome>;
}
