# AI, phone alert, email and SMS providers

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

## Email (`lib/email/index.ts`)

| State | Settings |
| --- | --- |
| Test (console) | default on a local database or with `NEXUS_FICTIONAL_PILOT=true`; messages go to `dev_mailbox` |
| Resend | `NEXUS_MAIL_PROVIDER=resend`, `RESEND_API_KEY`, `NEXUS_MAIL_FROM` (a verified sending address) |
| Not configured | anything else; sign-in codes are refused rather than dropped |

Used for email-code sign-in (AD-002) and, when the office switches it on at `/admin/channels`, staff work updates (AD-023).

## SMS (`lib/sms/index.ts`)

| State | Settings |
| --- | --- |
| Test (console) | default on a local database or the fictional pilot; messages go to `dev_sms` |
| Twilio | `NEXUS_SMS_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM` or `TWILIO_MESSAGING_SERVICE_SID` |

Used only for safety paging (OP-011): when a safety report has no owner past the approved window, the office and the
principal get a text, if the office switched paging on and their phone is stored as + and the country code (e.g. +91).

Both channels start off for every college. Delivery runs in the background worker; nothing is sent from a web request.
SMS needs a paid provider, so the founder's free-only setup keeps it switched off; the phone alerts below cover the same
safety page for free.

## Phone alerts: free Web Push (`lib/push.ts`)

| State | Settings |
| --- | --- |
| Live | `NEXUS_PUSH_PUBLIC_KEY` (base64url, 65-byte uncompressed P-256 point), `NEXUS_PUSH_PRIVATE_KEY` (base64url, 32 bytes), `NEXUS_PUSH_SUBJECT` (`mailto:` or `https:` contact for the push services) |
| Not configured | any of the three missing or malformed; phone wake-ups are recorded as skipped and every alert still arrives in the app |

Make the key pair once per deployment and keep the private key on the server:

```sh
npx tsx scripts/generate-vapid-keys.ts
# or with Node alone:
node -e "const k=require('node:crypto').generateKeyPairSync('ec',{namedCurve:'prime256v1'});console.log('NEXUS_PUSH_PUBLIC_KEY='+k.publicKey.export({type:'spki',format:'der'}).subarray(-65).toString('base64url'));console.log('NEXUS_PUSH_PRIVATE_KEY='+k.privateKey.export({format:'jwk'}).d)"
```

Changing the key pair later means every member turns phone alerts on again. Web Push costs nothing: the browser makers'
push services (Google, Mozilla, Apple, Microsoft; any other host is refused) carry the wake-up, and no account or key with
them is needed beyond the VAPID pair.

What is sent: an empty POST signed with VAPID (RFC 8292), `Content-Length: 0`, no redirects followed. The alert itself
stays in NEXUS (`push_message`); the service worker (`public/sw.js`) fetches the member's own unread alerts from
`/api/push` with their session. Who gets what:

- Riders who turned on phone alerts in Transport: the bus approaching alert (TR-022, woken at once by `sendPush`), and
  every trip notice they receive in the app (delay or disruption, cancellation, replacement bus, all-clear; TR-018,
  TR-019, TR-021), in their notice language.
- The transport office and the route teacher: bus and driver SOS, driver reports, riders who need help, overdue promised
  updates.
- The office and the principal: a safety report with no owner past the approved window (OP-011). This page is policy and
  cannot be muted; the worker skips it if the report gets an owner first.

Delivery: the alert's own transaction stores it (with a trigger for the safety page), and the worker step
`deliverPush()` (`scripts/worker.ts`) claims due alerts under a lease, sends with no transaction open, one wake-up per
phone even when several alerts wait, and records sent, no phone, muted or skipped. Network errors, timeouts, 429 and 5xx
are retried after 30 s, 1, 2 and 4 minutes and given up after five tries; other refusals are not retried; 404 and 410
remove the subscription. Alerts older than an hour, alerts already seen in the app, members who left or lost the
addressed role, and kinds the member muted for phones in Notifications are not sent. The office switches phone alerts on
or off for the college at `/admin/channels` (on unless switched off), with phones set up per role, the latest wake-ups and
failures by category.

What is proven locally: signing, the host allowlist, the empty body, claim and lease, retry and backoff, 404/410 removal,
mutes, the office switch, recipients and college isolation, all against a stub push service (`tests/push-alerts-channel.test.ts`,
`tests/push.test.ts`, `tests/notification-delivery.test.ts`). What is not: delivery through a real push service to a real phone.

## Outside research sources (`lib/literature-index.ts`, `lib/research-feeds.ts`)

Two read-only adapters for research work. Both are **off** until the founder approves them for a college; the code path
behind each is built and tested against stub transports and a built-in fixture. No real index or feed has been called.

### External publication index (FC-022)

| State | Settings | Behaviour |
| --- | --- | --- |
| Off | nothing | The publication library page says the external index is not switched on; only the college library is searched. |
| OpenAlex | `NEXUS_LITERATURE_INDEX=openalex`, `NEXUS_LITERATURE_INDEX_INSTITUTIONS` (comma-separated college ids) | A teacher's keyword search also calls the OpenAlex works API (free, no key) and shows its records labelled with source, record id and retrieval time. |
| Fixture | `NEXUS_LITERATURE_INDEX=fixture`, only on a local database or with `NEXUS_FICTIONAL_PILOT=true` | Three fictional records in the OpenAlex response shape, through the same mapping. Never leaves the process. The browser suite runs with it. |

What leaves the college: only the search words (emails, links, handles and runs of ten or more digits are removed; at most
six words) and the year range. The author box, names, emails, the college and the member are never sent. Each member may
run 20 outside searches an hour; the same search within ten minutes reuses the stored answer. A timeout (6 s), an answer
over 1 MB, a redirect or any error shows "External index unavailable" and the library search still works. Only records the
index flags as open access are shown as open access. A teacher may save a record into a department library they add to;
the entry keeps `index_provider`, `index_id` and `retrieved_at`, and the save is audited (`publication.saved_from_index`).
Stored outside searches and their records are kept one day.

### Outside opportunity feeds (FC-021)

| State | Settings | Behaviour |
| --- | --- | --- |
| Off | nothing | The office and department heads can list RSS or Atom feed addresses per department; NEXUS never reads them. |
| HTTP | `NEXUS_RESEARCH_FEEDS=http`, `NEXUS_RESEARCH_FEEDS_INSTITUTIONS` (comma-separated college ids) | The worker (`scripts/worker.ts`) reads each feed of those colleges about every six hours (retry within an hour after a failure). |
| Fixture | `NEXUS_RESEARCH_FEEDS=fixture`, only on a local database or with `NEXUS_FICTIONAL_PILOT=true` | A fictional feed derived from the address answers instead; the address is not read. |

Each read: https only, every host and redirect target must resolve to a public address (at most three redirects), 8 s
timeout, 512 KB cap. A document with a DOCTYPE or entity declaration is refused whole, so no entity is ever expanded. At
most 30 items a read; items are de-duplicated by link within the department. New items wait as suggestions that only the
department head sees; the head shares one through the same opportunity path as their own form (the link to the original
notice is kept) or dismisses it. Nothing from a feed reaches teachers before the head shares it.

Before switching either on for a college: confirm the founder's approval, add the college id to the matching
`*_INSTITUTIONS` variable, and check one search or one feed read by hand on the deployment.
