import Link from "next/link";
import { outsideLimits } from "../../../lib/outside-key";

export const metadata = { title: "Using other software", description: "How a college website or notice board reads the timetable and notices of College OS, and what it can never read." };

const example = (text: string) => <pre tabIndex={0} style={{ overflowX: "auto" }}><code>{text}</code></pre>;

// Open to anyone, signed in or not. Every sentence is held by tests/outside-key.test.ts and lib/outside-key.ts: change the page when they change.
export default function Software() {
  return <main className="app-main stack" id="main" style={{ maxWidth: "44rem", marginInline: "auto", paddingInline: 16 }}>
    <header className="hero"><h1>College OS and other software</h1>
      <p className="meta">A college website, a screen in the hall or another program can show what College OS knows. This page says how, and what it never gives.</p></header>
    <section className="panel stack"><h2>What it can read</h2>
      <ul>
        <li><strong>The class timetable.</strong> Subject, class, room and time, and whether a class is cancelled.</li>
        <li><strong>Notices to the whole college.</strong> Not the ones to one class, one department or one building.</li>
        <li><strong>Attendance counts per class.</strong> How many classes were held, and how often students were present or absent, all together. A class with fewer than {outsideLimits.fewest} students shows no counts.</li>
      </ul>
      <p>It can also leave a notice as a <strong>draft</strong>, if the office allows it. A person in the office reads it and posts it, or does not.</p>
    </section>
    <section className="panel stack"><h2>What it never gives</h2>
      <p>No name of a student, teacher or parent. No marks, fees or USN. Nobody’s own attendance. Nothing of another college.</p>
    </section>
    <section className="panel stack"><h2>How to start</h2>
      <ol>
        <li>Somebody in the college office opens College setup, then Keys for other software.</li>
        <li>They write which software it is for and press Make a key. The key is shown once.</li>
        <li>They give the key and the address on that page to the person who sets up the software.</li>
      </ol>
      <p>Until then everything here is off. The office can take a key back at any time, and it stops at once. It also stops when the person who made it leaves the office.</p>
    </section>
    <section className="panel stack"><h2>How to ask</h2>
      <p>Send the key with each call. Keep it on your own server, never in a page that visitors open.</p>
      {example(`GET /api/college/COLLEGE/timetable?from=2027-01-04&days=5&class=EEE A
Authorization: Bearer cos_...`)}
      <dl>
        <dt><code>timetable</code></dt><dd><code>from</code> is the first day; without it, today. <code>days</code> is 1 to {outsideLimits.days}. <code>class</code> is optional.</dd>
        <dt><code>notices</code></dt><dd>The newest {outsideLimits.notices} that are still shown.</dd>
        <dt><code>attendance</code></dt><dd>This semester, for each class and subject. The marks as teachers took them; approved exceptions are not taken out.</dd>
      </dl>
      <p>The answer is JSON. Times are in UTC, like <code>2027-01-04T03:30:00.000Z</code>.</p>
      {example(`{ "classes": [ { "class": "EEE A", "subject": "Applied Physics", "batch": null,
  "room": "LH-2", "starts": "2027-01-04T03:30:00.000Z",
  "ends": "2027-01-04T04:30:00.000Z", "cancelled": false } ] }`)}
    </section>
    <section className="panel stack"><h2>How to leave a draft</h2>
      {example(`POST /api/college/COLLEGE/notices
Authorization: Bearer cos_...
Idempotency-Key: a new UUID for each notice
Content-Type: application/json

{ "title": "Library closed on Friday", "text": "It opens again on Monday." }`)}
      <p>The answer is 201 and <code>{'{ "id": "...", "state": "draft" }'}</code>. The draft waits under Notices for the person who made the key. The same Idempotency-Key stores it only once.</p>
    </section>
    <section className="panel stack"><h2>When it says no</h2>
      <dl>
        <dt>400</dt><dd>Something in the question is wrong. The answer says what.</dd>
        <dt>401</dt><dd>No key, a wrong one, or one that was taken back.</dd>
        <dt>403</dt><dd>The key is for another college, or it may only read.</dd>
        <dt>404</dt><dd>There is no such thing to ask for.</dd>
        <dt>429</dt><dd>More than {outsideLimits.callsPerHour} calls in an hour. Keep the last answer and ask again later.</dd>
      </dl>
      <p>The office’s record of changes has every key made and taken back, the days a key was used, and every draft.</p>
      <p><Link className="button" href="/">Open College OS</Link></p>
    </section>
  </main>;
}
