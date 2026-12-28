import { PageHeader } from "../page-header";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { Chrome } from "../chrome";
import { DegreeRecords } from "../degree-records/view";

export const metadata = { title: "Internships and projects" };

export default async function Internships({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string }> }) {
  const [selection, user] = await Promise.all([searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  return <Chrome user={user} current={current} section="/internships">
    <PageHeader title="Internships and projects" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context={current.role === "student" ? "Keep your internship, mini project and final-year project here with the certificate or report." : "Check your students' internships, mini projects and final-year projects."} />
    <DegreeRecords current={current} group="internship" />
  </Chrome>;
}
