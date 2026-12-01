import type { Metadata } from "next";
import { statusLabel, verifyPassport } from "../../../lib/passport";

export const metadata: Metadata = { title: "Check an achievement passport · NEXUS College OS", robots: { index: false, follow: false }, referrer: "no-referrer" };
export const dynamic = "force-dynamic";

// INV-012: public check of a passport link. No sign-in; shows only the records the student chose, who issued each,
// when, and whether it is still valid. A revoked or expired passport shows nothing about the student.
export default async function PassportCheck({ params }: { params: Promise<{ token: string }> }) {
  const result = await verifyPassport((await params).token);
  return <main className="app-main stack" id="main" style={{ maxWidth: "44rem", marginInline: "auto", paddingInline: 16 }}>
    <h1>Achievement passport</h1>
    {result.state === "active" ? <>
      <section className="panel stack" aria-labelledby="holder-title">
        <h2 id="holder-title">{result.holder} · {result.institution}</h2>
        <p>{result.purpose}</p>
        <p className="meta">Shared on {result.created_on} · Valid until {result.expires_on}. Each record below was checked against the college’s records just now.</p>
      </section>
      <section className="panel stack" aria-labelledby="records-title">
        <h2 id="records-title">Records</h2>
        <ul className="items">{result.items.map((item, index) => <li key={index}><article className="stack" aria-label={item.title}>
          <div className="row spread"><h3>{item.title}</h3><span className={item.status === "valid" ? "tag" : "tag tag-attention"}>{statusLabel[item.status]}</span></div>
          <p className="meta">{item.detail}</p>
          <p className="meta">Issued by {item.issuer} on {item.issued_on}</p>
          {item.reason && <p className="meta">{item.reason}</p>}
        </article></li>)}</ul>
      </section>
    </> : <section className="panel stack" aria-label="Passport status">
      <h2>{result.state === "revoked" ? "The holder revoked this passport"
        : result.state === "expired" ? `This passport expired on ${result.expires_on}`
        : result.state === "busy" ? "This passport has been checked many times in the last hour"
        : "No passport matches this link"}</h2>
      <p>{result.state === "revoked" || result.state === "expired" ? `It no longer shows any records. Ask the holder for a new link if you still need to check their records with ${result.institution}.`
        : result.state === "busy" ? "Try again later." : "Check that the whole link was copied."}</p>
    </section>}
    <p className="meta">NEXUS College OS shows only what the holder chose to share. It does not record who opens this page.</p>
  </main>;
}
