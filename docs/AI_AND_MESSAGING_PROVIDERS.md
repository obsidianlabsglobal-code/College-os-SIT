# AI, phone alert, email and SMS providers

NEXUS talks to outside providers through one adapter per channel. Each adapter is chosen by environment variables only,
so turning a provider on is a deployment setting, not a code change. With nothing set, every page says the channel is
**not configured** and keeps working without it. Tests never call a real provider and never need a key.

## AI model (`lib/providers/ai.ts`)

Every AURA writing path uses it: catalog agents (FC-029, AGST, AGFT, AGCM-003), the course tutor (PL-001, PL-002), the
knowledge and faculty assistants (AI-017, AI-018), event suggestions (AI-005) and the typed-request assistant (request
interpretation and the AI-005 event proposal from a typed message, see below), all through the same settings.

| State | Settings | Behaviour |
| --- | --- | --- |
| Not configured | nothing | Agents show the cited records; written parts say no model is switched on. |
| Anthropic | `AURA_MODEL_ENABLED=true`, `ANTHROPIC_API_KEY`, `AURA_MODEL_INSTITUTIONS` (this college's id), `AURA_MODEL_PRICES` with a price for `AURA_MODEL_ROUTINE` (default `claude-haiku-5-5`) | Priced port: every call reserves its worst case under the office's AI spend limits (AI-010) and is settled from the reported tokens and provider request id. |
| Google Gemini | `NEXUS_AI_PROVIDER=gemini`, `GEMINI_API_KEY`, `GEMINI_INSTITUTIONS` (this college's id), `GEMINI_MODEL_ROUTINE` (required) | Free tier by default (price 0). Every prompt passes the personal data guard; requests are capped per minute and per day. See below. |
| Test model | `NEXUS_AI_PROVIDER=fake`, only on a local database or with `NEXUS_FICTIONAL_PILOT=true` | Deterministic: quotes the first usable sentence of up to three supplied materials, each cited. Not a real model. |

Before switching Anthropic on for a college: set the office's AI spending limits (`/aura/spend`), check the model price on
the provider's pricing page, and run `scripts/aura-smoke.ts` once. A model is approved per college, never globally.
The Agent studio (`/aura/studio`) shows the current state to the office and the principal.

What is proven locally: the switch, all three ports, the grounding and citation checks, spend reservation and settlement, the
typed-request assistant on both providers (tests/aura-assistant-gemini.test.ts), and the real Anthropic and Gemini clients'
request and response handling against a stub transport. What is not: the quality of a
real model. No real Gemini or Anthropic call has been made.

### Google Gemini (`lib/providers/gemini.ts`, free services only)

Chosen because the founder approved free services only. NEXUS calls the public REST endpoint
`https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent` with the platform `fetch` (no extra
package), the key in the `x-goog-api-key` header, a system instruction, one user turn and `responseMimeType:
application/json` with a response schema derived from the same zod schema the Anthropic port uses. The answer is parsed and
validated the same way; any failure throws so the runtime refuses it. No automatic retry.

| Setting | Meaning |
| --- | --- |
| `NEXUS_AI_PROVIDER=gemini` | Selects Gemini for every AURA writing path. Without it Gemini is never used, even with a key set. |
| `GEMINI_API_KEY` | Server-only key from Google AI Studio. |
| `GEMINI_INSTITUTIONS` | Comma-separated college ids approved for Gemini. Separate from `AURA_MODEL_INSTITUTIONS` on purpose: Google's free-tier data terms differ from Anthropic's, so a college is approved for each provider on its own. |
| `GEMINI_MODEL_ROUTINE` | **Required.** The model id to call. The code assumes no model id: pick a current Flash-Lite or Flash id from Google's model list and check it is still offered before setting it. |
| `GEMINI_MODEL_COMPLEX` | Optional; defaults to the routine model. Kept for parity with the Anthropic settings; today every path uses the routine model. |
| `GEMINI_TIER` | `free` (default) or `paid`. |
| `GEMINI_PAID_TERMS_APPROVED=true` and `GEMINI_PAID_TERMS_NOTE` | Only on the paid tier: the office's recorded approval of Google's paid data terms (the note names who approved and when, at most 200 characters, and is shown in the Agent studio). Both are needed to stop the personal data guard. |
| `GEMINI_MODEL_PRICES` | USD per million tokens, as JSON (`{"<model>":{"input":0,"output":0}}`). On the free tier it defaults to 0; the paid tier needs a price or Gemini stays off. |
| `GEMINI_RPM`, `GEMINI_RPD` | Request caps for the whole deployment (default 5 a minute, 100 a day). Set them to the quota shown for your key and model in Google AI Studio, or lower. |
| `GEMINI_MAX_OUTPUT_TOKENS`, `GEMINI_TIMEOUT_MS` | Defaults 1500 and 20000. |
| `GEMINI_THINKING_BUDGET` | Optional; passed as `thinkingConfig.thinkingBudget` for models that think (0 switches thinking off where the model allows it). |

**Spend and counts (AI-010).** Gemini is a priced port even at price 0, so every call is reserved under the office's AI
spending limits before it is made (a 1 micro-dollar reservation at price 0), refused if a limit is already passed, and
settled from Google's token counts (`promptTokenCount` as input; `candidatesTokenCount` plus `thoughtsTokenCount` as output)
with Google's `responseId` as the provider request id. Reservations also count runs. A metadata-only call log
(`ai_provider_call`, db/800) records each request the port is asked to make: outcome, model, whether text was redacted and how
many items were removed, response id and tokens. It holds no prompt or answer text. The request caps are counted from it across
every server process and college (Google's quota belongs to the key), under one lock, over a rolling minute and a rolling 24
hours. Over a cap the request is refused in plain words ("…per-minute request limit has been reached, so this request was
not sent…") and never sent. A fictional usage statement line with the response id reconciles against the recorded call on
`/aura/spend` like any other provider.

**Personal data guard (`lib/providers/personal-data.ts`).** Google may use free-tier prompts to improve its products. So on
the free tier (and on the paid tier without a recorded approval) every request passes `guardPrompt` inside the Gemini port,
before the request cap and before anything is sent, so no caller can skip it. It:

- replaces the names of the college's own members (current and former members' account names, approved name corrections and
  sign-up names; full names in any case, a single first or last name when written with a capital) with "Person A",
  "Person B" …, and puts the names back into the answer locally after it returns;
- replaces USNs (for example `4SI24EC001`) and labelled roll, register, admission, staff or ID numbers with "(ID removed)",
  email addresses with "(email removed)", phone numbers and runs of ten or more digits with "(number removed)";
- drops every sentence that ties a person to marks, grades, results, percentages or attendance ("(Personal marks removed.)")
  or to health or medical words ("(Personal health detail removed.)"). A sentence is tied to a person when it names one or,
  in a text that names someone, uses he, she, his, her or him. Class-level figures ("the class average was 72%") stay;
- refuses the whole request when its own task names a person and is about marks, results or health, when a material id (used
  for citations) carries personal data, or when nothing is left to send. The person sees the plain reason in place of the AI
  wording; the records are still shown; the reservation is settled as failed at no cost.

Limits of the guard: it recognises only names on the college's own member list (a visitor's name is not recognised), and it
removes whole sentences rather than guessing, so some harmless sentences about a person and a result are dropped too.

The office sees the note "Free-tier AI (Gemini) may be used by Google to improve its products, so NEXUS removes personal data
before sending, and some requests are refused." beside the model's state in the Agent studio, on Pilot health (with the last
24 hours' counts of requests sent, redacted and refused) and on AI spending.

**Typed requests (`lib/aura/assistant.ts`).** The AURA chat box follows the same switch. With `NEXUS_AI_PROVIDER=gemini`
(this college in `GEMINI_INSTITUTIONS`, a model set) a typed request that needs interpretation, including an event proposal
from a typed message, goes to Gemini's routine model; otherwise the Anthropic settings decide exactly as before. When Gemini
is selected but not approved for the college, the request fails with the same plain reason the Agent studio shows, and
Anthropic is not used instead. The test model (`NEXUS_AI_PROVIDER=fake`) only quotes materials, so it does not interpret
typed requests; with it set the Anthropic settings still decide. The person still ticks "Allow sending this message to
Google Gemini" (or "to Anthropic") for each message; under the box the free-tier note is shown. The request is sent by
`lib/providers/gemini-structured.ts`, which applies the same order as the Gemini port: personal data guard (the typed
message and the officer club names put into the system text; names come back into the proposal locally), then a last check
over exactly the system text and message that would leave, then the request caps, then the one call. The client itself
cannot skip it, even a replaced one. The call is reserved in the chat ledger (`aura_model_call`, provider `gemini`, under the
office's limits for "Understanding typed requests" or "Club event suggestions"), settled from Google's token counts at 0 on
the free tier, and keeps Google's response id. A request the guard or a cap refuses is never sent: its reservation is settled
as failed at no cost and the person sees the plain reason. An event proposal is still only a proposal: nothing is written
until the owner reviews the draft and confirms it (the existing deterministic approval step).

Before switching Gemini on for a college: record the founder's and the office's approval, set `GEMINI_INSTITUTIONS`, set the
model id and the caps from Google AI Studio, set the office's AI spending limits, and check one agent run by hand on the
deployment. Nothing in this repository has called Gemini.

## Email (`lib/email/index.ts`)

| State | Settings |
| --- | --- |
| Test (console) | default on a local database or with `NEXUS_FICTIONAL_PILOT=true`; messages go to `dev_mailbox` |
| Resend | `NEXUS_MAIL_PROVIDER=resend`, `RESEND_API_KEY`, `NEXUS_MAIL_FROM` (a verified sending address) |
| Not configured | anything else; sign-in codes are refused rather than dropped |

Used for email-code sign-in (AD-002) and, when the office switches it on at `/admin/channels`, staff work updates (AD-023).
Sign-in codes are sent straight from the sign-in request through the adapter (they do not go through the staff outbox);
account recovery uses the same email-code sign-in, so there is no separate recovery email. Staff updates go through the
`channel_delivery` outbox and the background worker.

### Daily and monthly email limit (`lib/email/quota.ts`, `db/820_mail_quota.sql`)

The pilot uses Resend's free plan: 3,000 emails a month and 100 a day for the whole account. NEXUS keeps its own count so
it never asks Resend for more than that.

| Setting | Default | Meaning |
| --- | --- | --- |
| `NEXUS_MAIL_DAILY_CAP` | 100 | Emails a day for the whole server. |
| `NEXUS_MAIL_MONTHLY_CAP` | 3000 | Emails a month for the whole server. |
| `NEXUS_MAIL_SIGNIN_RESERVE` | 30 | Emails of each day (and of each month) that staff email may never use, so sign-in codes always have room. |

- **When it applies.** Always with `NEXUS_MAIL_PROVIDER=resend` (the defaults above). The console adapter is not limited
  unless one of the three settings is set, so local development and tests are unaffected. A value that is not a whole
  number (or a cap below 1) falls back to the default; it never removes the limit. The reserve is never more than a cap.
- **Reset rule.** A day is a UTC calendar day, 00:00 to 24:00 UTC (5:30 am to 5:30 am India time). This is the rule
  Resend documents for its daily quota ("a UTC calendar day ... resets at midnight UTC", Resend knowledge base, account
  quotas and limits, read 1 December 2026). Resend does not say when a free account's monthly quota resets (its pages
  mention only the billing cycle for paid plans), so NEXUS counts a month as a UTC calendar month. If the Resend account's
  month starts on another day, set `NEXUS_MAIL_MONTHLY_CAP` lower to leave a margin. Resend also counts each recipient
  separately and counts received email; NEXUS sends one recipient per message and receives none.
- **One count per server.** Every college on the server shares the count, because they share one Resend account. The
  counters (`mail_quota`) hold numbers only, never a recipient, subject or message.
- **Never over the cap.** Each email is counted before it is sent by one database function that locks today's and this
  month's counter rows, so web servers and workers sending at the same moment can never pass the cap. An email is given
  back when the provider certainly did not take it (refused, not configured); a timeout or network error keeps its count,
  because it may have been sent.
- **Sign-in codes first.** Staff email stops once the day's total reaches the cap minus the reserve (70 of 100 by
  default), and likewise for the month. Sign-in codes may use the whole cap. When even a sign-in code would pass the cap,
  the sign-in page says plainly that email is at today's (or this month's) limit, no code was sent, and to sign in with a
  password, try again after 5:30 am India time, or ask the college office. It is checked before the code is asked for, so
  nobody waits for a code that never comes.
- **Staff email waits, it is not dropped.** Past its share, staff email stays queued in `channel_delivery` exactly as it
  was: no attempt counted, no failure, same retry and backoff. After the UTC day (or month) resets, the worker sends the
  waiting emails oldest first. Switching staff email off still skips waiting emails as before.
- **What the office sees.** `/admin/channels` shows today's and this month's counts (sign-in codes and staff emails)
  against the caps, how many of the college's staff emails wait for the reset, and a notice from 80% of either cap, when
  staff email is paused, and at the cap. When email hits the limit, each college's office gets one in-app notice a day
  (kind `mail_limit`, never emailed), linking to the page.
- **Known limits.** Anyone can ask for sign-in codes for any address (new students sign up that way), so a flood of code
  requests could use up the day's sign-in allowance; the per-address (10 per 10 minutes) and per-email (5 an hour) limits
  still apply and password sign-in keeps working. If Resend itself answers that a quota is used up (HTTP 429), the email
  is retried with the usual backoff and given back to NEXUS's count.

What is proven locally (tests/mail-cap.test.ts): the exact cap, the reserve, the monthly cap, two workers at once, the
spill-over across a simulated day change, the office warning and notice, and the sign-in reservation and its message, all against
PostgreSQL with the console adapter or a stub transport. No real Resend account was used. The office page's browser test
(tests/mail-cap.e2e.ts) runs in local test mode, where no limit applies.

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
| Live, self-made keys (11 Dec) | both key settings empty: the web server makes one P-256 pair the first time a page needs it and keeps it in the server-only `push_key` table (`db/999_zzzzzzzzz_push_keys.sql`); browsers subscribe with that public key and wake-ups are signed with it. The settings win when set. Subject: `NEXUS_PUSH_SUBJECT`, else `mailto:` the sending address (`NEXUS_MAIL_FROM`, or `NEXUS_GMAIL_USER` with the gmail provider), else the `https` `BETTER_AUTH_URL` (or `VERCEL_PROJECT_PRODUCTION_URL`) |
| Not configured | a key or the subject malformed, or no subject can be found; phone wake-ups are recorded as skipped and every alert still arrives in the app |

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
