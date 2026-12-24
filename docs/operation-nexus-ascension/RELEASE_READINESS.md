# Release readiness

Base: live commit `dc2fd23e`. Way back: promote the deployment that serves `dc2fd23e`. The new migrations only add tables, columns, triggers and
functions (011 also points the bus fee record at the student instead of their stop choice), so the older build keeps working on the new schema (each lane ran older test files against it).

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
3. One attendance minimum and one way to compare: four minimums are stored today, and the policy page treats 84.95% to 84.99% as 85% while exam
   eligibility does not. Two screens can therefore disagree about one student. The staff counts below the minimum already use exact counts.
4. Whether a new teacher may correct attendance recorded before they took over.

## Way back

The older build (`dc2fd23e`) keeps working on the schema with 010 to 013, 020, 021 and 040; 88 of its own transport, library, lab, operations and
guardian tests pass there. Nothing needs undoing. While it runs:

- One trip per service per day still holds, because the database keeps the rule (`transport_trip_once`, 012), not the app. The older "create week
  trips" leaves such a day out. Its "create one trip" says "Choose an active schedule and a date on its service day" for a day that already has one.
- A service it retires and adds again within the hour (or at the same time) counts as the same service. Trips already planned keep the old time there;
  only the newer build moves them to the new one.
- Its sheet import changes the bus list only, not a route's stops, and does not tell a rider whose stop left the list. "My bus" says "none chosen yet".
- A hold the library desk released reads as cancelled. The reason stays stored.
