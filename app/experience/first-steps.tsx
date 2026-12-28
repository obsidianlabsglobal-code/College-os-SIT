import Link from "next/link";
import { hasPublishedNotice } from "../../lib/connected";
import { offerings } from "../../lib/assignments";
import { firstStepsHidden } from "../../lib/guide";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { hideFirstStepsAction } from "../actions/guide";
import { roleLabels } from "../chrome";
import { ActionForm } from "../forms";

type Step = { title: string; detail: string; href: string; action: string };

/** Today for a brand-new staff member: who they are here and the first three things to do. Shown until they publish their
 * first notice in this role or hide it ("Got it, hide this"). shortcut: one signal for "new", upgrade to a per-step checklist if staff ask for one. */
export async function FirstSteps({ current, college }: { current: Scope; college: string }) {
  if (!["faculty", "hod", "principal", "admin"].includes(current.role)) return null;
  if ((await Promise.all([hasPublishedNotice(current), firstStepsHidden(current)])).some(Boolean)) return null;
  const query = workspaceQuery(current);
  const phone: Step = { title: "Turn on phone alerts", detail: "So approvals and replies reach you even when the app is closed.", href: `/settings?${query}#phone-alerts`, action: "Phone alerts" };
  const courses = current.role === "faculty" ? (await offerings(current)).length : 0;
  const steps: Step[] = current.role === "faculty" ? [
    { title: "Take attendance", detail: courses ? `You teach ${courses} ${courses === 1 ? "subject" : "subjects"} here. Tap Take attendance after any class you held.`
      : "Your HOD or the college office adds you to your subjects on Class subjects. Then Take attendance works for your classes.", href: `/attendance?institution=${current.institution}`, action: "Take attendance" },
    { title: "Post your first notice", detail: "Tell one of your classes about a lab, a test or a change. They can read it in the app at once.", href: `/notices?${query}`, action: "Notices" },
    phone,
  ] : current.role === "hod" ? [
    { title: "Approve people joining", detail: "Students who ask to join your department's classes wait for your decision.", href: `/approvals/students?${query}`, action: "Approvals" },
    { title: "Post to your department or one class", detail: "Everyone in the audience can read it in the app at once.", href: `/notices?${query}`, action: "Notices" },
    phone,
  ] : current.role === "principal" ? [
    { title: "Post your first notice", detail: "Reach the whole college, one department or one class. You see how many people opened it.", href: `/notices?${query}`, action: "Notices" },
    { title: "See what is waiting on you", detail: "Escalations and decisions that need the principal, oldest first.", href: `/work?${query}`, action: "My work" },
    phone,
  ] : [
    { title: "Set up classes, subjects and roles", detail: "Departments, classes and teachers come first; timetables and attendance build on them.", href: `/admin?${query}`, action: "College setup" },
    { title: "Approve people joining", detail: "Students and staff who asked to join wait here.", href: `/approvals/students?${query}`, action: "Approvals" },
    { title: "Post a notice", detail: "Reach the whole college, one class or the people using one building.", href: `/notices?${query}`, action: "Notices" },
  ];
  return <section className="panel stack first-steps" aria-labelledby="first-steps-title">
    <p className="app-kicker">Welcome{college ? ` to ${college}` : ""}</p>
    <h2 id="first-steps-title">You are signed in as {roleLabels[current.role].toLowerCase()}. Start here.</h2>
    <ol className="first-steps-list">{steps.map((step, n) => <li key={step.title}>
      <span className="first-steps-n" aria-hidden="true">{n + 1}</span>
      <div><strong>{step.title}</strong><p className="meta">{step.detail}</p></div>
      <Link className="button secondary" href={step.href}>{step.action}</Link>
    </li>)}</ol>
    <ActionForm action={hideFirstStepsAction} context={current} label="Got it, hide this" secondary />
  </section>;
}
