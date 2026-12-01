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
