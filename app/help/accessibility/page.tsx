import Link from "next/link";

export const metadata = { title: "Accessibility", description: "What College OS does so that everyone can use it, how it is checked, and what is not good enough yet." };

// Open to anyone, signed in or not. Every sentence here is held by a test or says that it is not: tests/a11y-pages.e2e.ts, tests/keyboard-journey.e2e.ts,
// tests/no-signal.e2e.ts, tests/contrast.test.ts, tests/page-check.test.ts. Change the page when they change.
export default function Accessibility() {
  return <main className="app-main stack" id="main" style={{ maxWidth: "44rem", marginInline: "auto", paddingInline: 16 }}>
    <header className="hero"><h1>College OS for everyone</h1>
      <p className="meta">What we do so that every student and teacher can use it, how we check it, and what is not good enough yet.</p></header>
    <section className="panel stack"><h2>What you can count on</h2>
      <ul>
        <li><strong>Without a mouse.</strong> Tab, Space, the arrow keys and Enter are enough. You always see where you are. The first Tab on a page offers to skip the menu.</li>
        <li><strong>With a screen reader.</strong> Pages, buttons, boxes and pictures that carry meaning have a name. Headings are in order.</li>
        <li><strong>Easy to read.</strong> Text stands out from its background, in the light and in the dark look. You can choose larger text and less movement in Settings.</li>
        <li><strong>Easy to press.</strong> Main buttons on a phone are at least 44 pixels high.</li>
        <li><strong>On a small phone.</strong> Pages fit a screen 320 pixels wide. Only wide tables move sideways, inside their own frame.</li>
        <li><strong>With a bad signal.</strong> If a form cannot be sent, the page says so and keeps what you typed.</li>
      </ul>
    </section>
    <section className="panel stack"><h2>How we check it</h2>
      <p>We aim for level AA of the international guidelines for web pages, WCAG 2.2. Before a change goes out, a program opens at least 60 pages for each of the five main roles, and
        the pages of the bus office and of drivers. It looks at names, headings, contrast, visible focus, button sizes and page width. Another one does the main job on ten daily pages with the keyboard only.</p>
    </section>
    <section className="panel stack"><h2>What is not good enough yet</h2>
      <ul>
        <li>No person who uses a screen reader, and no person with a disability, has tested College OS yet. A program finds only a part of the problems.</li>
        <li>Text over a picture or a colour fade is not measured.</li>
        <li>Bus maps need sight. The list of stops and times beside the map says the same in words.</li>
        <li>Files that teachers and offices upload may not work with a screen reader. Ask them for another format.</li>
        <li>Most pages are in English only.</li>
      </ul>
    </section>
    <section className="panel stack"><h2>Something does not work for you?</h2>
      <p>Tell the college office, in person or with a request in College OS. Say which page it was and what you wanted to do. You do not have to say why you need it.</p>
      <p><Link className="button" href="/">Open College OS</Link></p>
      <p className="meta">Last looked over on 28 December 2026.</p>
    </section>
  </main>;
}
