import { PageHeader } from "../page-header";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { Chrome } from "../chrome";
import { DegreeRecords } from "../degree-records/view";

export const metadata = { title: "Activity points" };

export default async function ActivityPoints({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string }> }) {
  const [selection, user] = await Promise.all([searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  return <Chrome user={user} current={current} section="/activity-points">
    <PageHeader title="Activity points" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context={current.role === "student" ? "Log your AICTE activities with a certificate or photo. VTU needs 100 points (75 for lateral entry) before it releases your degree." : "Check the activities your students logged and award their AICTE points. VTU needs 100 points (75 for lateral entry) for the degree."} />
    <DegreeRecords current={current} group="activity" />
  </Chrome>;
}
