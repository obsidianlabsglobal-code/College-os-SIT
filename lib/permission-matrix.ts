import type { Role } from "./scope";
import { deciders } from "./innovation/runtime";
import { experiments } from "./innovation/index";
import { catalog } from "./aura/catalog/index";
import { studentApproverRoles } from "./student-admission";
import { staffJoinRoles } from "./staff-join";
import { cellRoles, participantRoles } from "./ventures";

// ID permission matrix (Design Bible p13, checklist row 5): what each workspace role may do, read-only, taken from the rules
// the code enforces. Where a rule is an exported constant it is imported here, so the matrix moves with it. Where a rule is a
// page's own role gate, the page is named in `source` and tests/permission-matrix.test.ts checks the roles against that gate.
// Nothing here grants or widens access; it only describes it.

export const matrixRoles: readonly Role[] = ["student", "faculty", "hod", "principal", "admin", "transport", "driver"];

export type Permission = { area: string; label: string; roles: readonly Role[]; source: string };

const everyone = matrixRoles;
const union = (lists: readonly (readonly string[])[]) => matrixRoles.filter(role => lists.some(list => list.includes(role)));

export const permissions: readonly Permission[] = [
  // People and access
  { area: "People and access", label: "Give someone a role in the college", roles: ["admin"], source: "app/admin/page.tsx" },
  { area: "People and access", label: "Approve student sign-ups", roles: union([studentApproverRoles]), source: "lib/student-admission.ts studentApproverRoles" },
  { area: "People and access", label: "Approve staff sign-ups", roles: ["admin"], source: "app/approvals/staff/page.tsx" },
  { area: "People and access", label: "Join as staff with a code", roles: union([staffJoinRoles]), source: "lib/staff-join.ts staffJoinRoles" },
  { area: "People and access", label: "Read who changed what (audit)", roles: ["admin"], source: "app/audit/page.tsx" },
  // Teaching
  { area: "Teaching", label: "Grade submitted work", roles: ["faculty"], source: "app/grading/page.tsx" },
  { area: "Teaching", label: "Set up class subjects and teachers", roles: ["hod", "admin"], source: "app/subjects/page.tsx" },
  { area: "Teaching", label: "Ask for or decide attendance exceptions", roles: ["student", "hod"], source: "app/attendance-exceptions/page.tsx" },
  { area: "Teaching", label: "Mentoring", roles: ["student", "faculty", "admin"], source: "app/mentoring/page.tsx" },
  { area: "Teaching", label: "See what parents can see", roles: ["student", "faculty", "hod", "admin"], source: "app/guardians/page.tsx" },
  // Leadership
  { area: "Leadership", label: "Try a rule change before making it", roles: ["hod", "principal"], source: "app/decisions/page.tsx" },
  { area: "Leadership", label: "Accreditation evidence", roles: ["hod", "principal", "admin"], source: "app/accreditation/page.tsx" },
  { area: "Leadership", label: "Key numbers for each class", roles: ["principal", "admin"], source: "app/indicators/page.tsx" },
  { area: "Leadership", label: "Run innovation experiments",
    roles: union(experiments.map(item => item.roles)), source: "lib/innovation experiment roles" },
  { area: "Leadership", label: "Keep, revise or stop an innovation idea", roles: union([deciders]), source: "lib/innovation/runtime.ts deciders" },
  { area: "Leadership", label: "Fixes with an owner and a date", roles: everyone.filter(role => role !== "student"), source: "app/improvement/page.tsx" },
  { area: "Leadership", label: "Meetings and what was agreed", roles: everyone.filter(role => role !== "student"), source: "app/meetings/page.tsx" },
  { area: "Leadership", label: "Run the startup cell", roles: union([cellRoles]), source: "lib/ventures.ts cellRoles" },
  { area: "Leadership", label: "Take part in a startup venture", roles: union([participantRoles]), source: "lib/ventures.ts participantRoles" },
  // Money
  { area: "Money", label: "Budgets: money planned and spent", roles: ["hod", "principal", "admin"], source: "app/budgets/page.tsx" },
  { area: "Money", label: "Ask to buy something", roles: ["faculty", "hod", "principal", "admin"], source: "app/procurement/page.tsx" },
  { area: "Money", label: "Payments and receipts", roles: ["student", "principal", "admin"], source: "app/finance/page.tsx" },
  { area: "Money", label: "Certificates", roles: ["student", "admin"], source: "app/certificates/page.tsx" },
  // Staff life
  { area: "Staff life", label: "Ask for leave and see replies", roles: ["faculty", "hod", "principal", "admin"], source: "app/leave/page.tsx" },
  { area: "Staff life", label: "Research and funding", roles: ["faculty", "hod", "principal", "admin"], source: "app/growth/page.tsx" },
  // AURA
  { area: "AURA", label: "Use at least one AURA agent", roles: union(catalog.map(agent => agent.roles)), source: "lib/aura/catalog agent roles" },
];

/** How many AURA catalog agents each role may run, from the catalog itself. */
export function auraAgentCounts() {
  return Object.fromEntries(matrixRoles.map(role => [role, catalog.filter(agent => (agent.roles as readonly string[]).includes(role)).length])) as Record<Role, number>;
}
