import { redirect } from "next/navigation";
import { account, workspaces } from "../../lib/scope";

// /attendance: one stable address for "Take attendance" (menu button, Today, links in notices). It opens the teacher
// workspace's attendance section for the college asked for, or the first college where this account teaches. Accounts that
// do not teach go to their Today page.
export default async function Attendance({ searchParams }: { searchParams: Promise<{ institution?: string }> }) {
  const [user, params] = await Promise.all([account(), searchParams]);
  const options = await workspaces(user.id);
  const teaching = options.find(o => o.role === "faculty" && (!params.institution || o.id === params.institution))
    ?? options.find(o => o.role === "faculty");
  if (!teaching) redirect("/");
  redirect(`/?institution=${teaching.id}&role=faculty#attendance-workbench`);
}
