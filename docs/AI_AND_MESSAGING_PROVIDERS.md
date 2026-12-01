# AI, email and SMS providers

NEXUS talks to outside providers through one adapter per channel. Each adapter is chosen by environment variables only,
so turning a provider on is a deployment setting, not a code change. With nothing set, every page says the channel is
**not configured** and keeps working without it. Tests never call a real provider and never need a key.

## AI model (`lib/providers/ai.ts`)

Every AURA writing path uses it: catalog agents (FC-029, AGST, AGFT, AGCM-003), the course tutor (PL-001, PL-002), the
knowledge and faculty assistants (AI-017, AI-018) and event suggestions (AI-005, through the same settings).

| State | Settings | Behaviour |
| --- | --- | --- |
| Not configured | nothing | Agents show the cited records; written parts say no model is switched on. |
| Anthropic | `AURA_MODEL_ENABLED=true`, `ANTHROPIC_API_KEY`, `AURA_MODEL_INSTITUTIONS` (this college's id), `AURA_MODEL_PRICES` with a price for `AURA_MODEL_ROUTINE` (default `claude-haiku-5-5`) | Priced port: every call reserves its worst case under the office's AI spend limits (AI-010) and is settled from the reported tokens and provider request id. |
| Test model | `NEXUS_AI_PROVIDER=fake`, only on a local database or with `NEXUS_FICTIONAL_PILOT=true` | Deterministic: quotes the first usable sentence of up to three supplied materials, each cited. Not a real model. |

Before switching Anthropic on for a college: set the office's AI spending limits (`/aura/spend`), check the model price on
the provider's pricing page, and run `scripts/aura-smoke.ts` once. A model is approved per college, never globally.
The Agent studio (`/aura/studio`) shows the current state to the office and the principal.

What is proven locally: the switch, both ports, the grounding and citation checks, spend reservation and settlement, and the
real Anthropic client's request and response handling against a stub transport. What is not: the quality of a real model.
