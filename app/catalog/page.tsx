import Link from "next/link";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { courseCatalog, seatsText } from "../../lib/catalog";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { courseDetailsAction, offeringSeatsAction } from "../actions/course-details";

export const metadata = { title: "Course catalog" };

export default async function Catalog({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const search = (params.q ?? "").trim();
  const entries = await courseCatalog(current, search);
  const query = workspaceQuery(current);
  const departments = [...Map.groupBy(entries, e => e.department)];
  const courses = [...new Map(entries.map(e => [e.course_id, e])).values()];
  const facts = (row: (typeof entries)[number]) => `${row.credits ? `${Number(row.credits)} credits` : "Credits not recorded"}${row.prerequisites.length ? ` · Needs ${row.prerequisites.join(", ")}` : ""}`;
  return <Chrome user={user} current={current} section="/catalog">
    <PageHeader title="Course catalog" parent={{ href: `/?${query}`, label: "Today" }}
      context="Every offering configured for this institution, with its scheme, term, section and current teacher." />
    <section className="panel stack" aria-labelledby="catalog-title">
      <h2 id="catalog-title">Offerings by department</h2>
      <form method="get" className="row" role="search" aria-label="Search catalog">
        {[...new URLSearchParams(query)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <label>Course or department<input name="q" defaultValue={search} maxLength={80} /></label>
        <button className="button secondary">Search</button>
      </form>
      {departments.length ? departments.map(([department, rows]) => <section key={department} aria-label={department}>
        <h3>{department}</h3>
        <div className="table-scroll" role="region" aria-label={`${department} offerings`} tabIndex={0}><table>
          <thead><tr><th scope="col">Course</th><th scope="col">Credits and prerequisites</th><th scope="col">Scheme and term</th><th scope="col">Section</th><th scope="col">Seats</th><th scope="col">Teacher</th><th scope="col">{current.role === "admin" ? "Catalog" : "You"}</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.offering}>
            <th scope="row">{row.mine && (current.role === "student" || current.role === "faculty")
              ? <Link href={`/courses/${row.offering}?${query}`}>{row.course}</Link> : row.course}</th>
            <td>{facts(row)}</td><td>{row.scheme} · {row.term}</td><td>{row.section}</td><td>{seatsText(row)}</td><td>{row.faculty.join(", ") || "Not assigned"}</td>
            <td>{current.role === "admin" ? <ActionForm action={planningAction} context={current} operation={row.visible ? "catalog-hide" : "catalog-show"}
              label={row.visible ? "Hide" : "Show"} secondary><input type="hidden" name="offering" value={row.offering} /></ActionForm>
              : row.mine ? (current.role === "faculty" ? "Teaching" : "Enrolled") : "—"}</td>
          </tr>)}</tbody>
        </table></div>
      </section>) : <p>{search ? `No offerings match “${search}”.` : "No offerings are configured yet."}</p>}
    </section>
    {current.role === "admin" && courses.length > 0 && <section className="panel stack" aria-labelledby="course-details-title">
      <h2 id="course-details-title">Credits and prerequisites</h2>
      <p className="meta">Students see these in the catalog and in course discovery.</p>
      <ul className="items">{courses.map(course => <li key={course.course_id}><details>
        <summary>{course.course} · {facts(course)}</summary>
        <ActionForm action={courseDetailsAction} context={current} label="Save credits and prerequisites">
          <input type="hidden" name="course" value={course.course_id} />
          <label>Credits<input name="credits" type="number" min={0.5} max={40} step={0.5} defaultValue={course.credits ?? ""} /></label>
          <fieldset><legend>Prerequisite courses</legend>
            {courses.filter(other => other.course_id !== course.course_id).map(other => <label key={other.course_id}>
              <input type="checkbox" name="prerequisites" value={other.course_id} defaultChecked={course.prerequisite_ids.includes(other.course_id)} /> {other.course}</label>)}
          </fieldset>
        </ActionForm>
      </details></li>)}</ul>
    </section>}
    {current.role === "admin" && entries.length > 0 && <section className="panel stack" aria-labelledby="offering-seats-title">
      <h2 id="offering-seats-title">Seats per section</h2>
      <p className="meta">Students see seats left in the catalog and in course discovery. Seats left count the current student roster.</p>
      <ul className="items">{entries.map(row => <li key={row.offering}><details>
        <summary>{row.course} · {row.section} · {row.term} · {seatsText(row)}</summary>
        <ActionForm action={offeringSeatsAction} context={current} label="Save seats">
          <input type="hidden" name="offering" value={row.offering} />
          <label>Seats<input name="seats" type="number" min={1} max={1000} step={1} defaultValue={row.seat_limit ?? ""} /></label>
        </ActionForm>
      </details></li>)}</ul>
    </section>}
  </Chrome>;
}
