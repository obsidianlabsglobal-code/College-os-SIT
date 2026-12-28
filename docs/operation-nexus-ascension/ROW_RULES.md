# Keeping colleges apart: the check on every query, and a design for rules inside the database

All colleges share one database. Every college-owned table carries `institution_id`, foreign keys between such tables include it, and every query names it.
This page says how that is checked, and what a second check inside PostgreSQL (row level security) would take. The second one is a design; it is not built.

## Built: a check on every query text

`tests/college-filter.test.ts` reads all SQL in `lib/` and `app/` from the source, about 3,600 texts, with constants and helper functions put in place and both sides of a choice read.
It asks the database which tables carry a college. A query fails the test when a college-owned table in it is not held to one college: directly, or through a chain of joins that ends at one.
An `OR` beside the filter, a filter that only limits the other side of a `LEFT JOIN`, one inside `NOT` or `CASE`, and a filter that compares a table with itself do not count.

- Queries that rightly look across colleges are listed in the test by function and table, each with its reason: the person's own memberships, a parent's own links, private keys and device keys, the
  background worker, backup and health. A new table in such a function still fails, and so does an entry that is no longer needed.
- As a trial the filter was taken out of 1,829 texts, one at a time. The check noticed 1,828; in the last one the same table was tied to the college a second time, so nothing was lost.
- It takes about 5 to 10 seconds. It does not read functions kept in the database, and it trusts that the parameter is the college of the session (`lib/scope.ts` checks that).

## Design: row rules in the database

### What the app does today

- Pages and forms connect as `nexus_app`, the worker as `nexus_worker`, migrations as the owner. The hosted connection goes through a pooler that hands out a connection per transaction, so a
  setting has to be made with `SET LOCAL` inside a transaction. A setting on the connection could stay for the next person.
- There are about 1,080 single reads outside a transaction (`db.query`) and about 550 transactions. The pool does not know the college of a read; only its parameters do.
- About 40 functions look across colleges for a good reason (listed in the test above).

### Measured cost

A fictional college with 1,000 students and 283,566 marks, rules on 15 tables with people's records, 14 page functions, the middle of nine runs in turn. The machine was busy, so single rows move by 20% or
more; read the totals. Answers with and without rules were the same.

| Rule | All 14 functions | Largest change |
| --- | ---: | --- |
| None | 2,252 ms | |
| Same college, or no college set (the older release would keep working) | 3,850 ms (+71%) | Office attendance charts 877 to 2,124 ms |
| Same college only | 2,303 ms (+2%) | within the noise |
| Same college only, setting read once per query | 2,576 ms (+14%) | |

One small read takes 0.10 ms alone and 0.26 ms with its own transaction and setting, on the same machine. On a hosted database that is two more trips over the network for each read or joined group of reads.

The rule that lets a query through when no college is set costs too much, because PostgreSQL can no longer use the college in its indexes. The strict rule is fast enough but stops every query that does not set
the college, and that is the older release and every place not changed yet.

### The way that fits: a second role

1. Migration: a role `nexus_college` that cannot sign in, granted to `nexus_app`, with the same table rights. Turn row rules on for the chosen tables with two policies: `nexus_app` and
   `nexus_worker` get `USING (true)` (PostgreSQL drops it from the plan, so it costs nothing), `nexus_college` gets `institution_id = current_setting('nexus.college')::uuid` for reading and writing.
   The older release keeps connecting as `nexus_app` and notices nothing. With no college set, `nexus_college` gets an error instead of rows.
2. The views over attendance (`attendance_latest_mark`, `attendance_standing`, `offering_semester`, `attendance_offering_target`) run with their owner's rights; they need `security_invoker`, and their speed measured
   again. Functions with the owner's rights (30, five of them on these tables) stay outside the rules and are reviewed by hand.
3. `lib/db.ts`: `collegeRead(scope, text, values)` and `collegeTransaction(scope, run)` send `BEGIN; SET LOCAL ROLE nexus_college; SET LOCAL nexus.college = …` first. The joined reads of a page
   (`lib/read-batch.ts`) share one transaction, so a page pays for the two extra trips once per group, not once per read.
4. Move one area at a time, people's records first: attendance, marks, submissions, fees, cases, requests, leave, mentoring. After each area a test calls its functions with the other college's filter
   taken away and expects no rows.
5. When an area is complete, take the right to its tables away from `nexus_app`, so a new query that forgets the role fails at once.

Way back: switch the helpers in step 3 to the plain role with one setting, then turn the row rules off on the tables. No data changes in any step.

Estimate: steps 1 to 3 about one day, step 4 about half a day for each area with its tests. It is worth it once a second real college is on the same database.
