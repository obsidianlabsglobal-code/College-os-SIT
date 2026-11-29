# Careers and research verification

Application source `bab488a` starts from audit `fc796fd`. Migrations 095–098 add skill targets, learning credentials, an optional published room, and team invitations. All tests used local fictional records.

| Registry row | Behavior exercised |
| --- | --- |
| CR-011 | Add a skill goal, link an owned, verified portfolio record, and stop showing the evidence once revoked. |
| CR-012 | Match a chosen target against current enrolled courses, eligible published research, and verified opportunities. Matching uses text and does not estimate the student's suitability. |
| CR-028 | Submit an issuer link, review it as an authorized office member, and see the decision as the student. NEXUS does not fetch the link. |
| CR-029 | Find eligible openings and the room the head published. Mentor expertise is shown only when the lead has a published listing. Room references do not reserve rooms. |
| CR-030 | Opt in, receive a lead's invitation, accept it explicitly, and leave. Tenant, roster, ownership, duplicate, and capacity checks are exercised in the database. |

Screenshots from Chromium at 390 × 844 and 1366 × 768.

| Journey | Phone | Desktop |
| --- | --- | --- |
| Skill goals and pathways | [390 px](career-skills-390.png) | [1366 × 768](career-skills-1366.png) |
| Credentials | [390 px](credentials-390.png) | [1366 × 768](credentials-1366.png) |
| Research openings | [390 px](research-opening-390.png) | [1366 × 768](research-opening-1366.png) |
| Team invitations | [390 px](research-team-390.png) | [1366 × 768](research-team-1366.png) |

Fresh PostgreSQL was migrated twice and seeded. Lint, typecheck, build and the production dependency audit passed. Database and unit tests passed 214/214. The focused Chromium run passed 4/4. The full Chromium run passed 90, with 11 configuration skips, and included the fictional transport scenarios. The tutor Chromium check passed 1/1. The initial browser run exposed two test selectors that were corrected before the passing run.
