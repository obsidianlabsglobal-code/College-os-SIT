import { db } from "./db";
import type { Scope } from "./scope";
import { departmentTree } from "./visual-insights";
import { departmentClubs } from "./club-departments";
import { fleetMap } from "./transport/fleet-map";

// Design Bible row 413: the campus ecosystem as one network for leadership. Every part reuses a query that already
// decides what this role may read: departments, classes and teachers from departmentTree (HOD: own departments;
// principal and office: the college), clubs as counts per linked department (HOD: departmentClubs; principal and office:
// active clubs, names never needed), and bus routes from the fleet map (principal only, as on Transport).

export type Ecosystem = {
  departments: { name: string; clubs: number; classes: { section: string; students: number; subjects: number; teachers: string[] }[] }[];
  unlinkedClubs: number;
  routes: { label: string; stops: number; active: number }[];
};

export async function campusEcosystem(scope: Scope): Promise<Ecosystem | null> {
  if (scope.role !== "hod" && scope.role !== "principal" && scope.role !== "admin") return null;
  const [tree, clubs, fleet] = await Promise.all([departmentTree(scope),
    scope.role === "hod" ? departmentClubs(scope).then(rows => rows.filter(r => r.state === "active").map(r => ({ department: r.department as string | null, clubs: 1 })))
      : db.query<{ department: string | null; clubs: number }>(`SELECT d.name AS department,count(*)::int AS clubs FROM club c
          LEFT JOIN club_department cd ON (cd.institution_id,cd.club_id)=(c.institution_id,c.id)
          LEFT JOIN department d ON (d.institution_id,d.id)=(cd.institution_id,cd.department_id)
          WHERE c.institution_id=$1 AND c.state='active'
            AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.role IN ('principal','admin') AND m.ended_at IS NULL)
          GROUP BY d.name ORDER BY d.name NULLS LAST`, [scope.institution, scope.account, scope.role]).then(r => r.rows),
    scope.role === "principal" ? fleetMap(scope) : null]);
  const departments = new Map<string, Ecosystem["departments"][number]>();
  for (const row of tree) {
    const d = departments.get(row.department) ?? { name: row.department, clubs: 0, classes: [] };
    d.classes.push({ section: row.section, students: row.students, subjects: row.subjects, teachers: row.teachers });
    departments.set(row.department, d);
  }
  let unlinkedClubs = 0;
  for (const c of clubs) {
    const d = c.department ? departments.get(c.department) : undefined;
    if (d) d.clubs += c.clubs;
    else if (c.department) departments.set(c.department, { name: c.department, clubs: c.clubs, classes: [] });
    else if (!c.department) unlinkedClubs += c.clubs;
  }
  const routes = (fleet?.routes ?? []).map(r => ({ label: r.label, stops: r.stops.length, active: r.active }));
  if (!departments.size && !routes.length && !unlinkedClubs) return null;
  return { departments: [...departments.values()].sort((a, b) => a.name.localeCompare(b.name)), unlinkedClubs, routes };
}
