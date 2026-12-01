import Link from "next/link";
import { Icon } from "./experience/workspace-icon";

// Empty state: one line about what is missing, one useful next step.
export default function NotFound() {
  return <main className="shell state-screen" id="main">
    <span className="state-icon"><Icon name="search" /></span>
    <h1>Page unavailable</h1>
    <p>This page does not exist, or your account cannot open it. Return to your workspace to find records you can access.</p>
    <Link className="button secondary" href="/">Return to workspace</Link>
  </main>;
}
