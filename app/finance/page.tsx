import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { OfficeFees, PrincipalFees, StudentFees } from "./fees";
import { FinanceInvoices } from "./invoices";

export const metadata = { title: "Fees and invoices" };

// AD-013 fee reconciliation and AD-030 finance office invoices. Fictional records only; no money moves and nothing is sent.
export default async function Finance({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["student", "admin", "principal"].includes(current.role)) notFound();
  const student = current.role === "student";
  return <Chrome user={user} current={current} section="/finance">
    <PageHeader title={student ? "Your fees" : "Fees and invoices"} parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context={student ? "Your approved fees and the payments matched to them. Pay through the college's fee system; NEXUS only shows the matched record."
        : current.role === "principal" ? "Decide fees and invoices the finance office recorded. Every decision keeps your reason."
        : "Fee records, fee-system imports and vendor invoices. NEXUS records them; it moves no money."} />
    {student && <StudentFees actor={current} />}
    {current.role === "principal" && <PrincipalFees actor={current} />}
    {current.role === "admin" && <OfficeFees actor={current} />}
    {!student && <FinanceInvoices actor={current} />}
  </Chrome>;
}
