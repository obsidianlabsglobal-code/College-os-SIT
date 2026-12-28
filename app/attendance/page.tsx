import { redirect } from "next/navigation";
import { rollSheetHref } from "../../lib/roll-entry";
import { account, workspaces } from "../../lib/scope";

export const metadata = { title: "Attendance" };

// /attendance: one stable address for "Take attendance" (menu button, Today, links in notices). It opens the quick roll sheet
// for the college asked for, or the first college where this account teaches: straight to the class going on now, or to the
// short list of classes that wait. Accounts that do not teach go to their Today page.
export default async function Attendance({ searchParams }: { searchParams: Promise<{ institution?: string }> }) {
  const [user, params] = await Promise.all([account(), searchParams]);
  const options = await workspaces(user.id);
  const teaching = options.find(o => o.role === "faculty" && (!params.institution || o.id === params.institution))
    ?? options.find(o => o.role === "faculty");
  if (!teaching) redirect("/");
  redirect(rollSheetHref({ institution: teaching.id }));
}
