import Link from "next/link";
import { Icon } from "./experience/workspace-icon";

export const metadata = { title: "Page unavailable" };

// Empty state: one line about what is missing, one useful next step.
export default function NotFound() {
  return <main className="shell state-screen" id="main">
    <span className="state-icon"><Icon name="search" /></span>
    <h1>Page unavailable</h1>
    <p>This page does not exist, or your account cannot open it. Go back to Today to find what you can open.</p>
    <Link className="button secondary" href="/">Back to Today</Link>
  </main>;
}
