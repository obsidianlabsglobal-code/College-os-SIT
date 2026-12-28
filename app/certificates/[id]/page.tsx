import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { PrintButton } from "../../mentoring/print-button";
import { recordOpened } from "../../../lib/record-access";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { kindLabel, printableCertificate } from "../../../lib/certificates";
import styles from "./print.module.css";

export const metadata = { title: "Certificate" };

/** A printable copy of one issued certificate: its own student or the office. The browser's print makes the paper or PDF copy. */
export default async function PrintableCertificatePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ id }, query, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(query.institution, query.role);
  const certificate = await printableCertificate(current, id);
  if (!certificate) notFound();
  await recordOpened(current, "details", [certificate.student_id]);
  const check = `/verify?code=${certificate.verification_code}`;
  const checkAt = (() => { try { return new URL(check, process.env.BETTER_AUTH_URL).toString(); } catch { return check; } })();
  const revoked = certificate.state === "revoked";
  return <Chrome user={user} current={current} section="/certificates">
    <PageHeader title={`${kindLabel[certificate.kind]} certificate`} parent={{ href: `/certificates?${workspaceQuery(current)}`, label: "Certificates" }}
      context={revoked ? "The college has withdrawn this certificate. It is no longer valid." : "Print it, or choose Save as PDF in the print window."} />
    {!revoked && <div className={`${styles.actions} ${styles.noPrint}`}><PrintButton label="Print certificate" /></div>}
    <article className={styles.sheet} data-state={certificate.state} aria-label={`${kindLabel[certificate.kind]} certificate for ${certificate.student}`}>
      <header><p className={styles.college}>{certificate.institution}</p><span className={styles.state}>{revoked ? "Revoked · not valid" : "Issued"}</span></header>
      <p className={styles.title}>{kindLabel[certificate.kind]} certificate</p>
      <p className={styles.body}>{certificate.body}</p>
      <dl className={styles.facts}>
        <div><dt>Issued to</dt><dd>{certificate.student}</dd></div>
        <div><dt>Issued by</dt><dd>{certificate.institution}</dd></div>
        <div><dt>Date of issue</dt><dd>{certificate.issued_on}</dd></div>
        <div><dt>Verification code</dt><dd className={styles.code}>{certificate.verification_code}</dd></div>
        <div><dt>Check it is genuine</dt><dd><Link href={check}>{checkAt}</Link></dd></div>
        {revoked && certificate.revoke_reason && <div><dt>Reason withdrawn</dt><dd>{certificate.revoke_reason}</dd></div>}
      </dl>
    </article>
  </Chrome>;
}
