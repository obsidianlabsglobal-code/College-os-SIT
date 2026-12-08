import Link from "next/link";

/** For someone who reached sign-in without their college's QR link: the join page for each kind of person. */
export function JoinLinks() {
  return <nav className="join-links" aria-label="Join NEXUS">
    <p className="meta">New to NEXUS and no join link from your college? Choose who you are:</p>
    <ul>
      <li><Link href="/join/student">Joining as a student?</Link></li>
      <li><Link href="/join/faculty">Joining as a teacher?</Link></li>
      <li><Link href="/join/hod">Joining as a head of department?</Link></li>
      <li><Link href="/join/admin">Joining as college office staff?</Link></li>
    </ul>
  </nav>;
}
