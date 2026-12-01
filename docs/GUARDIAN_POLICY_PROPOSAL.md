# Guardian access policy — PROPOSAL, NOT APPROVED

**Status: proposal, not approved.** No college has approved this policy. NEXUS ships the guardian module switched off for every
college. It stays off until the college office records, in NEXUS, that the college approved a guardian relationship and consent
policy (who approved it, the date, the policy version and where the approved text is kept). That record is audited. Until then no
guardian link can be created, accepted or read, and every guardian page shows nothing.

This document is the conservative policy the module was built and tested against (GU-001 to GU-011). A college may approve it as
written, or change it; any change needs a code review before the switch is turned on. GU-012 (schools and minors) is out of scope
and stays blocked.

Version label used in tests and demos: `NEXUS-GU-PROPOSAL-1`.

## Principles

1. A relationship alone confers no access (docs/SECURITY_MODEL.md). Access needs a verified relationship **and** a live,
   record-specific, revocable grant from the student.
2. The student is an adult college student and decides. Nothing is shared by default.
3. Every read re-checks everything, with no caching: the college switch, the relationship, the grant (record type, start, expiry,
   revocation), the guardian's separate identity and the student's current enrolment.
4. Guardians read; they do not change student records. The only things a guardian can start are a message to an authorized
   teacher, a meeting request, and a service request of a kind the student delegated.
5. Every guardian read and action is audited with metadata only (who, which grant, which record type, when), never the content read.

## The switch (per college)

- Only the college office (an active admin) records the decision: approved by (name and post of the college authority), the date of
  approval, the policy version and a reference to the approved text. Each record is kept; switching off is another record with a
  reason. The latest record decides. Both are audited (`guardian.policy_approved`, `guardian.policy_withdrawn`).
- While the switch is off: students cannot invite, the office cannot record relationships, guardians cannot accept invitations,
  grants cannot be made and every guardian read is refused. Existing links and grants stay stored but give nothing.

## GU-001 Identity

- A guardian signs in with their **own** email-code account (the same 6-digit email code sign-in as everyone else). It is never the
  student's account and never shared with the student.
- A guardian account must not hold any membership (student, staff or office) in the same college. Separate identity keeps a
  guardian view from mixing with any other role.
- The office verifies the person who accepted the invitation against a document it checks **offline** (in person or at the
  counter). NEXUS records only the kind of document checked (government photo ID, college admission record, birth certificate,
  court or guardianship order, or other), the outcome (verified or not verified) and who checked it and when. **No document,
  number or copy is stored.** "Not verified" ends the link.

## GU-002 Relationship

- Started in one of two ways:
  - the student invites a guardian by email and states the relationship (parent, legal guardian, other family member, sponsor); or
  - the office records the relationship, with the evidence type it saw.
- Active only when **all** hold: the guardian signed in and accepted, the student confirmed (an invitation the student sent counts
  as confirmed; an office-recorded link needs the student's own confirmation), and the office recorded a verified identity check.
- At most three open guardian links per student. The student, the guardian or the office can end a link at any time; ending it
  stops every grant under it.

## GU-003 Grants

- The student chooses, per active link: the record types (published progress summary, attendance records, guardian notices,
  messages to my teachers, delegated service requests and which kinds, transport, meetings), a purpose in their own words, and a
  duration of at most **180 days** (about one semester).
- Grants are never edited. To change what is shared, the student revokes and grants again. The full grant history (consent history)
  is kept and shown to the student.

## GU-004 Revocation

- The student revokes a grant, or ends the link, at any time. The next read is refused: every guardian read locks and re-checks
  the grant in the same database transaction that reads the record, and nothing is cached.
- Grants also end on their expiry, when the student's membership ends or is suspended, when the college switch is turned off, or
  when the link ends.

## GU-005 to GU-011 What a guardian may see or do (only with the matching grant)

| Row | Record type | What the guardian gets |
| --- | --- | --- |
| GU-005 | Progress summary | Published assignment results on current courses only, as one total (lib/published-marks.ts). Drafts, feedback and other students never. |
| GU-006 | Attendance records | The student's present or absent marks for the last 60 days, latest revision of each class. No exceptions, reasons or corrections. |
| GU-007 | Guardian notices | Published office notices marked "Also share with guardians" that have not expired. Students and staff see the same notices. |
| GU-008 | Messages | An in-app conversation with the student's current mentor and the teachers of the student's current courses. Nothing goes out by email or text. Teachers see a conversation only while the grant is live. |
| GU-009 | Service requests | Start a request of a kind the student delegated, on the student's behalf. It joins the normal office queue, marked as raised by a guardian, and the student sees it with their own requests. The guardian sees only requests they raised. |
| GU-010 | Transport | The student's route name and today's trip status and times for that route. Not the student's stop, boarding, location, other riders or the driver (docs/TRANSPORT_PARENT_VIEW.md). |
| GU-011 | Meetings | Request a meeting with an authorized teacher; the teacher accepts with a place or declines; after the time the teacher records whether it was held. The guardian can cancel before it starts. |

## Not in this proposal

- Minors and schools (GU-012), fee data, grades per assignment, feedback text, timetables, location tracking, email or SMS to
  guardians, guardian-to-guardian contact, and any office or HOD override of a student's grant.
- Retention: links, grants, messages and meetings are kept like other college records until a retention policy is approved.

## What the college must decide before switching on

1. Whether guardian access is in scope for the pilot at all (docs/PARALLEL_PLAN.md item 4).
2. The identity documents the office accepts, who may check them, and an appeal route.
3. Whether the record types, the 180-day maximum and the three-link limit above are acceptable.
4. Legal review of consent wording for adult students, and a retention period.
