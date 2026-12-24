# Release readiness

Base: live commit `dc2fd23e`. Way back: promote the deployment that serves `dc2fd23e`. The three new migrations only add tables, columns and
functions, so the older build keeps working on the new schema (each lane ran older test files against it).

## Must be true before going live

1. The whole local suite passes on fresh databases, and CI passes on the exact commit, browser tests included.
2. The independent review has no open S0 or S1 finding on changed code.
3. Migrations: clean run, second run, and upgrade from the live schema.
4. A tester who wrote none of it has walked the new screens with fictional data.

## Decisions that are the founder's or the college's

1. Timely alerts: the host runs the worker once a night. Either turn on the 15-minute caller (two repository secrets) or run a small pass after a
   web request. Until then most alerts arrive the next morning.
2. SOS and safety alerts on office phones: they show on the Transport and Cases pages but no phone rings. Needs the college's approved response
   policy (who answers, when, and that it does not replace emergency services).
3. One attendance minimum: four are stored today, so two screens can disagree.
4. Whether a new teacher may correct attendance recorded before they took over.
