import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { WorkflowError } from "../../../lib/assignments";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { departmentDependencies, dependencyLabels, waitingAges, type DependencyLink } from "../../../lib/department-dependencies";
import { localeDateFormat } from "../../../lib/locale-format";
import { WaitNetwork } from "../../experience/design-charts";
import { AgeingBars } from "../../experience/leadership-charts";

// DH-026: where the department's requests wait on other offices, and where other people's requests wait on the
// department, from the records' own timestamps. Counts and times only; a link shows where time passed, not why.
const duration = (hours: number | null) => hours === null ? "—" : hours < 48 ? `${Math.round(hours * 10) / 10} h` : `${Math.round(hours / 24)} days`;
const units: Record<string, string> = { "Your department": "your department", Office: "the office", Principal: "the principal" };
const since = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });

function Links({ rows, label, empty }: { rows: DependencyLink[]; label: string; empty: string }) {
  if (!rows.length) return <p>{empty}</p>;
  return <div className="table-scroll" role="region" aria-label={label} tabIndex={0}><table>
    <thead><tr><th scope="col">What</th><th scope="col">From → waiting on</th><th scope="col">Records</th><th scope="col">Still waiting</th>
      <th scope="col">Typical wait</th><th scope="col">Time passed</th></tr></thead>
    <tbody>{rows.map(row => <tr key={`${row.workflow}|${row.from_unit}`}>
      <th scope="row">{dependencyLabels[row.workflow] ?? row.workflow}</th><td>{row.from_unit} → {row.to_unit}</td><td>{row.records}</td>
      <td>{row.waiting}{row.oldest_waiting_hours !== null && <span className="meta"> · oldest {duration(row.oldest_waiting_hours)}</span>}</td>
      <td>{row.median_hours === null ? (row.records < 3 ? "Too few to show" : "—") : duration(row.median_hours)}</td><td>{duration(row.hours)}</td>
    </tr>)}</tbody>
  </table></div>;
}

export const metadata = { title: "Department dependencies" };

export default async function DepartmentDependencies({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "hod") notFound();
  const query = workspaceQuery(current);
  const choice = { from: params.from || undefined, to: params.to || undefined, department: params.department || undefined };
  let data: Awaited<ReturnType<typeof departmentDependencies>> | null = null, problem: string | null = null;
  try { data = await departmentDependencies(current, choice); } catch (error) {
    if (!(error instanceof WorkflowError) && !(error instanceof z.ZodError)) throw error;
    problem = error instanceof WorkflowError ? error.message : "Choose valid dates.";
    data = await departmentDependencies(current, {}).catch(() => null);
  }
  const ages = data ? await waitingAges(current, data.department ?? undefined) : [];
  const outgoing = data?.links.filter(row => row.direction === "outgoing") ?? [], incoming = data?.links.filter(row => row.direction === "incoming") ?? [];
  const waitingOut = outgoing.reduce((n, row) => n + row.waiting, 0), waitingIn = incoming.reduce((n, row) => n + row.waiting, 0);
  return <Chrome user={user} current={current}>
    <PageHeader title="Department dependencies" parent={{ href: `/?${query}`, label: "Department" }}
      context="Requests your department sent to other offices, and requests other people sent to your department, with how long each step took. A wait shows where time passed, not why." />
    {problem && <p className="error" role="alert">{problem}</p>}
    {data && <>
      <section className="panel stack" aria-labelledby="period-title">
        <h2 id="period-title">Period</h2>
        <form method="get" className="row" aria-label="Choose the period">
          <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
          {data.departments.length > 1 && <label>Department<select name="department" defaultValue={data.department ?? ""}>
            <option value="">All departments you head</option>{data.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
          <label>From<input type="date" name="from" defaultValue={data.from} required /></label>
          <label>To<input type="date" name="to" defaultValue={data.to} required /></label>
          <button className="button secondary">Show</button>
        </form>
        <p className="meta">{data.departments.filter(d => !data.department || d.id === data.department).map(d => d.name).join(", ")} · records started from {data.from} to {data.to}.
          Typical wait is the median, shown once a step has three or more records.</p>
        <dl className="metrics" aria-label="Waiting now">
          <div><dt>Waiting on other offices</dt><dd>{waitingOut}</dd></div>
          <div><dt>Waiting on your department</dt><dd>{waitingIn}</dd></div>
        </dl>
        <WaitNetwork title="Who waits on whom" links={data.links.map(l => ({ from: l.from_unit, to: l.to_unit, records: l.records, waiting: l.waiting, what: dependencyLabels[l.workflow] ?? l.workflow }))} />
      </section>

      <section className="panel stack" aria-labelledby="outgoing-title">
        <h2 id="outgoing-title">Waiting on other offices</h2>
        <p className="meta">Teaching allocation proposals and laboratory bookings the office decides, and purchase requests the office prepares and the principal authorizes.</p>
        <Links rows={outgoing} label="Waiting on other offices" empty="Your department sent no requests to other offices in this period." />
      </section>

      <section className="panel stack" aria-labelledby="incoming-title">
        <h2 id="incoming-title">Waiting on your department</h2>
        <p className="meta">Department cases, attendance exception requests and attendance corrections on your department&apos;s classes.</p>
        <Links rows={incoming} label="Waiting on your department" empty="Nobody sent your department a request in this period." />
      </section>

      <section className="panel stack" aria-labelledby="open-title">
        <h2 id="open-title">Open items</h2>
        <p className="meta">Everything still waiting now, oldest first, whenever it started. Attendance corrections are counted above; each teacher decides them in their class.</p>
        <AgeingBars title="How long open items have waited" buckets={ages} ours="Waiting on your department" theirs="Waiting on other offices" />
        {data.open.length ? <ul className="items">{data.open.map((item, n) => <li key={n} className="row spread">
          <span><Link href={`${item.href.split("#")[0]}${item.href.includes("?") ? "&" : "?"}${query}${item.href.includes("#") ? `#${item.href.split("#")[1]}` : ""}`}>{item.title}</Link>
            <span className="meta"> · {dependencyLabels[item.workflow]} · waiting since {since.format(item.since)}</span></span>
          <span className={item.waiting_on === "Your department" ? "tag tag-attention" : "tag"}>Waiting on {units[item.waiting_on] ?? item.waiting_on.toLowerCase()}</span>
        </li>)}</ul> : <p className="empty-state">Nothing is waiting right now.</p>}
      </section>
    </>}
  </Chrome>;
}
