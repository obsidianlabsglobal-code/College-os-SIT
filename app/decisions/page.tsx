import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { supportCurves, supportCutoffScenario, thresholdCurves, thresholdScenario } from "../../lib/department";
import { ATTAIN_PERCENT } from "../../lib/outcomes";
import { timetableAssumptions, timetableScenario, timetableScenarioOptions, type TimetableScenario } from "../../lib/timetable-scenario";
import { viewerLocale, localeDateFormat } from "../../lib/locale-format";
import { feeAssumptions, feeChange, feeScenario, feeScenarioOptions, feeScenarioSource, type FeeScenario, type FeeSide } from "../../lib/fee-scenario";
import { feeRupees } from "../../lib/fee-office";
import { WorkflowError } from "../../lib/assignments";
import { ZodError } from "zod";
import { ImpactLens, SplitBars, type LensSpoke } from "../experience/leadership-charts";
import { ScenarioSlider, type CurveRow } from "./scenario-slider";

const shifts: [number, string][] = [[-1440, "One day earlier"], [-120, "2 hours earlier"], [-60, "1 hour earlier"], [-30, "30 minutes earlier"], [0, "Same time"],
  [30, "30 minutes later"], [60, "1 hour later"], [120, "2 hours later"], [1440, "One day later"]];

/** Row 331: everything the room or time change touches, from the scenario's own rows. */
function lensSpokes(t: TimetableScenario): LensSpoke[] {
  if (!t.classes.length) return [];
  const count = (test: (r: TimetableScenario["classes"][number]) => boolean) => t.classes.filter(test).length;
  const rooms = [...new Set(t.classes.map(r => r.room))], moved = [...new Set(t.classes.filter(r => r.new_room !== r.room).map(r => r.new_room))];
  const clash = (label: string, n: number, what: string): LensSpoke => ({ label, value: n ? `${n} ${n === 1 ? "class" : "classes"}${what}` : "None", tone: n ? "clash" : "calm" });
  const students = t.classes.reduce((n, r) => n + r.students_clashing, 0);
  return [
    { label: "Upcoming classes moved", value: String(t.classes.length), tone: "move" },
    { label: "Students whose classes move", value: String(t.students_affected), tone: "move" },
    ...rooms.slice(0, 2).map((room): LensSpoke => ({ label: `Room now: ${room}`, value: `${count(r => r.room === room)} classes`, tone: "calm" })),
    ...moved.slice(0, 2).map((room): LensSpoke => ({ label: `Proposed room: ${room}`, value: t.capacity === null ? "Seats unknown" : `${t.capacity} seats, shortfall ${t.shortfall ?? 0}`, tone: (t.shortfall ?? 0) > 0 ? "clash" : "move" })),
    clash("Room already booked", count(r => Boolean(r.room_clash)), ""),
    clash("Teacher busy", count(r => r.teacher_clash), ""),
    clash("Section has another class", count(r => r.section_clash), ""),
    { label: "Student clashes", value: students ? `${students} across ${count(r => r.students_clashing > 0)} classes` : "None", tone: students ? "clash" : "calm" },
  ];
}

export const metadata = { title: "Decision simulation" };

export default async function Decisions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "principal" && current.role !== "hod") notFound();
  const principalView = current.role === "principal";
  const proposed = Number(params.threshold ?? 75);
  const cutoff = Number(params.cutoff ?? 50);
  const [rows, support, curves, supportPoints] = await Promise.all([thresholdScenario(current, proposed).then(r => r ?? []), supportCutoffScenario(current, cutoff).then(r => r ?? []),
    thresholdCurves(current), supportCurves(current)]);
  const query = workspaceQuery(current);
  const queryPairs = [...new URLSearchParams(query)] as [string, string][];
  // Rows 134 and 332: each section's sorted values feed the live slider and the now-against-proposed split view.
  const pointsOf = (list: { course: string; section: string; values: number[] }[], r: { course: string; section: string }) =>
    list.find(c => c.course === r.course && c.section === r.section)?.values ?? [];
  const attendanceCurve: CurveRow[] = rows.map(r => ({ key: `${r.course}|${r.section}`, label: `${r.course} · ${r.section}`, measured: r.measured,
    now: r.below_current, values: pointsOf(curves, r) }));
  const supportCurve: CurveRow[] = support.map(r => ({ key: `${r.course}|${r.section}`, label: `${r.course} · ${r.section}`, measured: r.assessed,
    now: r.below_line, values: pointsOf(supportPoints, r) }));
  // LE-018: the timetable scenario runs once a course and section is chosen; an invalid choice shows a plain message.
  const options = principalView ? await timetableScenarioOptions(current) : { offerings: [], rooms: [] };
  const move = { offering: params.tt_offering, room: params.tt_room || undefined, shift: Number(params.tt_shift ?? 0) };
  let timetable: TimetableScenario | null = null, timetableError: string | null = null;
  if (principalView && move.offering) {
    try { timetable = await timetableScenario(current, move); if (!timetable) timetableError = "Choose a course and section and a room from the lists."; }
    catch { timetableError = "Choose a different room, a time shift in 15-minute steps, or both."; }
  }
  // LE-018: the fee scenario runs once a fee is chosen; an invalid proposal shows its plain message.
  const feeOptions = principalView ? await feeScenarioOptions(current) : [];
  const feeMove = { code: params.fee_code, amount: params.fee_amount ?? "", due: params.fee_due ?? "", late: params.fee_late ?? "", on: params.fee_on ?? "", waive: params.fee_waive ?? "" };
  let fee: FeeScenario | null = null, feeError: string | null = null;
  if (principalView && feeMove.code) {
    try { fee = await feeScenario(current, feeMove); if (!fee) feeError = "Choose a fee from the list."; }
    catch (e) { feeError = e instanceof ZodError ? e.issues[0]?.message ?? "Check the proposal." : e instanceof WorkflowError ? e.message : "Check the proposal."; }
  }
  const day = (iso: string) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
  const feeRows: [string, (s: FeeSide) => number, boolean][] = fee ? [["Total billed", s => s.billed, true], ["Still owed", s => s.owed, true],
    ["Students who still owe", s => s.owing, false], [`Expected collected by ${day(fee.on)}`, s => s.expected, true],
    ["Students late today", s => s.late, false], ["Late fees", s => s.late_fees, true], ["Paid more than the amount", s => s.overpaid, true]] : [];
  const feeValue = (money: boolean, n: number) => money ? feeRupees(n) : String(n);
  const feeDiff = (money: boolean, n: number) => money ? feeChange(n, feeRupees) : n === 0 ? "No change" : `${n > 0 ? "+" : "−"}${Math.abs(n)}`;
  const feeDates = fee ? [...new Set([...fee.current.amounts_due_by, ...fee.proposed.amounts_due_by].map(r => r.due))].sort() : [];
  const dueOn = (s: FeeSide, d: string) => s.amounts_due_by.find(r => r.due === d)?.amount ?? 0;
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone });
  const clash = (r: TimetableScenario["classes"][number]) => [r.room_clash, r.section_clash && "the section has another class or sitting",
    r.teacher_clash && "the teacher is busy", r.students_clashing > 0 && `${r.students_clashing} student${r.students_clashing === 1 ? " has" : "s have"} another class`].filter(Boolean).join("; ") || "No clash";
  const current_ = rows[0]?.current ?? null;
  return <Chrome user={user} current={current} section="/decisions">
    <PageHeader title="Decision simulation" parent={{ href: `/?${query}`, label: "Today" }}
      context="Compare proposed changes with current rules on the same records before deciding. Nothing here changes any record." />
    <section className="panel stack" aria-labelledby="scenario-title">
      <h2 id="scenario-title">Attendance minimum scenario</h2>
      <p className="meta">Assumptions: each student’s rate so far from each class’s latest attendance record; no future classes. Absences inside an approved exception are left out, as for student eligibility. The proposal replaces every scheme minimum. {current_ === null ? "No attendance policy is approved yet." : rows.some(r => r.scheme_rule) ? "Approved minimums include scheme rules; each section is compared with its own." : `The approved minimum is ${current_}%.`}</p>
      <ScenarioSlider form="Scenario" name="threshold" label="Proposed minimum (%)" initial={proposed} hidden={[...queryPairs, ["cutoff", String(cutoff)]]}
        rows={attendanceCurve} nowLabel="Below the minimum in force" title="Now compared with the proposed minimum" noun="students" />
      {rows.length ? <><ul className="items only-phone">{rows.map(r => <li key={`${r.course}|${r.section}`} className="stack"><strong>{r.course} · {r.section}</strong>
        <span className="meta">{r.measured} with records · below approved {r.below_current ?? "—"} · below proposed {r.below_proposed}</span></li>)}</ul>
      <div className="table-scroll only-laptop" role="region" aria-label="Scenario results" tabIndex={0}><table>
        <thead><tr><th scope="col">Course · section</th><th scope="col">Students with records</th><th scope="col">Below approved</th><th scope="col">Below proposed ({proposed}%)</th></tr></thead>
        <tbody>{rows.map(r => <tr key={`${r.course}|${r.section}`}><th scope="row">{r.course} · {r.section}</th><td>{r.measured}</td>
          <td>{r.below_current ?? "—"}</td><td>{r.below_proposed}</td></tr>)}</tbody>
      </table></div></> : <p className="empty-state">No attendance has been recorded yet.</p>}
    </section>
    <section className="panel stack" aria-labelledby="support-title">
      <h2 id="support-title">Extra support cut-off scenario</h2>
      <p className="meta">Assumptions: each student’s average of their latest published results in the course so far; unpublished marks and future assessments are not counted. The current line is the {ATTAIN_PERCENT}% outcome attainment rule.</p>
      <ScenarioSlider form="Support scenario" name="cutoff" label="Proposed cut-off (%)" initial={cutoff} hidden={[...queryPairs, ["threshold", String(proposed)]]}
        rows={supportCurve} nowLabel={`Below ${ATTAIN_PERCENT}% now`} title="Now compared with the proposed cut-off" noun="students" />
      {support.length ? <><ul className="items only-phone">{support.map(r => <li key={`${r.course}|${r.section}`} className="stack"><strong>{r.course} · {r.section}</strong>
        <span className="meta">{r.assessed} with results · below {ATTAIN_PERCENT}% {r.below_line} · below proposed {r.below_proposed}</span></li>)}</ul>
      <div className="table-scroll only-laptop" role="region" aria-label="Support scenario results" tabIndex={0}><table>
        <thead><tr><th scope="col">Course · section</th><th scope="col">Students with results</th><th scope="col">Below {ATTAIN_PERCENT}%</th><th scope="col">Below proposed ({cutoff}%)</th></tr></thead>
        <tbody>{support.map(r => <tr key={`${r.course}|${r.section}`}><th scope="row">{r.course} · {r.section}</th><td>{r.assessed}</td>
          <td>{r.below_line}</td><td>{r.below_proposed}</td></tr>)}</tbody>
      </table></div></> : <p className="empty-state">No results have been published yet.</p>}
    </section>
    {principalView && <>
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
        <ImpactLens title="Impact lens: what this change touches" center={`${timetable.course} · ${timetable.section}`} detail={`${timetable.enrolled} enrolled`}
          spokes={lensSpokes(timetable)} />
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
    <section className="panel stack" aria-labelledby="fee-title">
      <h2 id="fee-title">Fee change scenario</h2>
      <p className="meta">Compare changing one fee&apos;s amount or due date, or waiving its late fee, before asking the office to change any fee record.</p>
      <p className="meta">{feeScenarioSource}</p>
      <ul className="meta">{feeAssumptions.map(a => <li key={a}>{a}</li>)}</ul>
      {feeOptions.length ? <form method="get" className="stack" aria-label="Fee scenario">
        {[...new URLSearchParams(query)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="threshold" value={proposed} /><input type="hidden" name="cutoff" value={cutoff} />
        <label>Fee<select name="fee_code" required defaultValue={feeMove.code ?? ""}><option value="" disabled>Choose</option>
          {feeOptions.map(o => <option key={o.code} value={o.code}>{o.label} · {o.code} · {o.students} student{o.students === 1 ? "" : "s"}</option>)}</select></label>
        <label>New amount (₹)<input name="fee_amount" inputMode="decimal" defaultValue={feeMove.amount} aria-describedby="fee-amount-hint" /></label>
        <p className="meta" id="fee-amount-hint">Leave empty to keep each student&apos;s amount.</p>
        <label>New due date<input name="fee_due" type="date" defaultValue={feeMove.due} aria-describedby="fee-due-hint" /></label>
        <p className="meta" id="fee-due-hint">Leave empty to keep each student&apos;s due date.</p>
        <label>Late fee per student (₹)<input name="fee_late" inputMode="decimal" defaultValue={feeMove.late} placeholder="0" /></label>
        <label><input name="fee_waive" type="checkbox" defaultChecked={feeMove.waive === "on"} /> Waive the late fee for this fee</label>
        <label>Expected collection by<input name="fee_on" type="date" defaultValue={feeMove.on} aria-describedby="fee-on-hint" /></label>
        <p className="meta" id="fee-on-hint">Leave empty for 30 days from today.</p>
        <div><button className="button secondary">Compare</button></div>
      </form> : <p className="empty-state">No fee has been approved for a current student yet.</p>}
      {feeError && <p className="error" role="alert">{feeError}</p>}
      {fee && <div className="stack" role="region" aria-label="Fee scenario results">
        <dl className="metrics">
          <div><dt>Students with this fee</dt><dd>{fee.students}</dd></div>
          <div><dt>Students affected</dt><dd>{fee.affected}</dd></div>
          <div><dt>Change in amount owed</dt><dd>{feeChange(fee.proposed.owed - fee.current.owed, feeRupees)}</dd></div>
          <div><dt>Change in late fees</dt><dd>{feeChange(fee.proposed.late_fees - fee.current.late_fees, feeRupees)}</dd></div>
        </dl>
        <p className="meta">{fee.label} · {fee.code} · payments matched so far {feeRupees(fee.paid)}
          {fee.new_amount !== null ? ` · new amount ${feeRupees(fee.new_amount)}` : ""}{fee.new_due ? ` · new due date ${day(fee.new_due)}` : ""}
          {` · late fee ${feeRupees(fee.late_fee)}${fee.waived ? ", waived" : ""}`}
          {fee.waiting ? ` · ${fee.waiting} fee${fee.waiting === 1 ? "" : "s"} waiting for approval not counted` : ""}</p>
        <SplitBars title="Now compared with the proposal" nowLabel="Now" proposedLabel="Proposed"
          rows={feeRows.map(([label, get, money]) => ({ key: label, label, now: get(fee.current), proposed: get(fee.proposed), nowText: feeValue(money, get(fee.current)),
            proposedText: feeValue(money, get(fee.proposed)), max: Math.max(1, Math.abs(get(fee.current)), Math.abs(get(fee.proposed))) }))}
          note="Each measure has its own scale: the longer bar is the larger of now and the proposal." />
        <ul className="items only-phone">{feeRows.map(([label, get, money]) => <li key={label} className="stack"><strong>{label}</strong>
          <span className="meta">Now {feeValue(money, get(fee.current))} · proposed {feeValue(money, get(fee.proposed))} · {feeDiff(money, get(fee.proposed) - get(fee.current))}</span></li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Fee comparison">
          <thead><tr><th scope="col">Measure</th><th scope="col">Now</th><th scope="col">Proposed</th><th scope="col">Change</th></tr></thead>
          <tbody>{feeRows.map(([label, get, money]) => <tr key={label}><th scope="row">{label}</th><td>{feeValue(money, get(fee.current))}</td>
            <td>{feeValue(money, get(fee.proposed))}</td><td>{feeDiff(money, get(fee.proposed) - get(fee.current))}</td></tr>)}</tbody>
        </table></div>
        <h3>Balances expected on each due date</h3>
        {feeDates.length ? <>
          <ul className="items only-phone">{feeDates.map(d => <li key={d} className="stack"><strong>{day(d)}</strong>
            <span className="meta">Now {feeRupees(dueOn(fee.current, d))} · proposed {feeRupees(dueOn(fee.proposed, d))}</span></li>)}</ul>
          <div className="table-scroll only-laptop"><table aria-label="Balances by due date">
            <thead><tr><th scope="col">Due date</th><th scope="col">Now</th><th scope="col">Proposed</th></tr></thead>
            <tbody>{feeDates.map(d => <tr key={d}><th scope="row">{day(d)}</th><td>{feeRupees(dueOn(fee.current, d))}</td><td>{feeRupees(dueOn(fee.proposed, d))}</td></tr>)}</tbody>
          </table></div>
        </> : <p className="empty-state">No balance falls due from today onwards.</p>}
      </div>}
    </section>
    </>}
  </Chrome>;
}
