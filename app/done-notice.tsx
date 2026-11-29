// After an action whose form disappears once the page refreshes (a decision, a revoke, an accepted invitation), the action
// redirects with ?done=<key>. The page shows the fixed message for that key here, so the result is never lost.
// Only known keys render; anything else in the address is ignored.
export function DoneNotice({ done, messages }: { done: string | undefined; messages: Record<string, string> }) {
  const message = done && Object.hasOwn(messages, done) ? messages[done] : null;
  return message ? <p className="success" role="status">{message}</p> : null;
}
