import { notFound } from "next/navigation";
import { Chrome } from "../../../chrome";
import { recordOpened } from "../../../../lib/record-access";
import { account, scope, workspaceQuery } from "../../../../lib/scope";
import { studentRecordPage } from "../../../../lib/student-record-page";
import { Sheet } from "../sheet";

export const metadata = { title: "Student record on one page" };

/** One student on one page, for the student, the mentor, the class mentor, the department head and the principal. Each reads only what their other pages show them. */
export default async function StudentRecord({ params, searchParams }: { params: Promise<{ student: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ student }, choice, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(choice.institution, choice.role), record = await studentRecordPage(current, student);
  if (!record) notFound();
  await recordOpened(current, "record", [record.id]);
  return <Chrome user={user} current={current} section="/mentoring/record"><Sheet record={record} query={workspaceQuery(current)} /></Chrome>;
}
