import type { ProviderStatus } from "../../lib/providers/ai";

// The AI model's state for the office, in plain words, shared by the Agent studio and Pilot health. When the provider
// comes with a notice (the free Gemini tier), it is shown as its own line so it is never missed.
export function AiModelStatus({ status, sent }: { status: ProviderStatus; sent?: { sent: number; refused_personal: number; refused_rate: number; redacted: number } | null }) {
  return <>
    <p><span className={`tag${status.state === "live" ? "" : " tag-attention"}`}>{status.state === "live" ? "Switched on"
      : status.state === "test" ? "Test model" : "Not configured"}</span> {status.detail}</p>
    {status.notice && <p role="note" data-ai-notice=""><strong>{status.notice}</strong></p>}
    {sent && <p className="meta">Last 24 hours: {sent.sent} sent ({sent.redacted} with personal details removed) · {sent.refused_personal} refused to protect
      personal data · {sent.refused_rate} refused at the request limit.</p>}
  </>;
}
