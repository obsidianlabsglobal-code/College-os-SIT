import { PRIVACY_LINE, PRIVACY_POINTS } from "../../lib/course-feedback";

/** What is hidden and what is not, the same words for everyone. */
export function Privacy() {
  return <section className="panel stack" aria-labelledby="private-title">
    <h2 id="private-title">Who can see what</h2>
    <p>{PRIVACY_LINE}</p>
    <details><summary className="touch">More about this</summary><ul>{PRIVACY_POINTS.map(point => <li key={point}>{point}</li>)}</ul></details>
  </section>;
}
