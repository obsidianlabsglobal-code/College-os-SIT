import { BrandMark } from "./brand";

// NEXUS Ink sign-in stage (4 Dec 2026): the ink slab with the honeycomb from the logo, the wordmark and one promise.
// Decorative and informational only; the form beside it carries every control.
export function AuthArt() {
  return <aside className="nx-auth-art" aria-label="About NEXUS">
    <span className="nx-orbit" data-art="orbital" aria-hidden="true" />
    <div className="nx-auth-brand"><BrandMark size={34} /><span>NEXUS<small>College OS</small></span></div>
    <div className="nx-auth-copy">
      <p className="nx-auth-kicker">One campus. One place.</p>
      <p className="nx-auth-title"><span className="nx-serif">Your college day,</span> in&nbsp;one <mark>calm</mark> place.</p>
      <ul className="nx-auth-points">
        <li><span aria-hidden="true" />Your next class, room and bus at a glance</li>
        <li><span aria-hidden="true" />Attendance in seconds for teachers</li>
        <li><span aria-hidden="true" />Notices, coursework and requests that reach you</li>
      </ul>
    </div>
    <p className="nx-auth-foot">An Obsidian Labs product</p>
  </aside>;
}
