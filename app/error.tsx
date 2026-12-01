"use client";

import { Icon } from "./experience/workspace-icon";

// Error state: say what failed, what is still safe, and offer one action.
export default function ErrorPage() {
  return <main className="shell state-screen" id="main">
    <span className="state-icon" data-tone="neutral"><Icon name="alert" /></span>
    <h1>Workspace unavailable</h1>
    <p>We could not load this page. Nothing you saved earlier is lost. Check your connection and try again.</p>
    <button className="button" onClick={() => window.location.reload()}>Try again</button>
  </main>;
}
