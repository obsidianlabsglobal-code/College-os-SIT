# Research experiments

Synthetic instances only. They show how algorithms behave under the stated assumptions, not what happens to students.
Protocol, generator, seeds and bar: `research/ascension/recovery/PREREGISTRATION.md`, committed before any code (`60cdc2fe`) and amended
once after development seeds, before the confirmatory run (`c48bf77e`). Numbers below: `research/ascension/recovery/results/`.

## 1. Academic recovery planner (programme C, INV-003)

**Decision: revise. It failed the pre-registered bar. Nothing goes into `lib/` or the app.** On a term that goes exactly as known, the planner
finds a workable plan far more often than today's advice. When people fall ill and work takes longer than expected, that advantage
disappears and it loses more subjects than today's advice does.

### Problem

A student behind in several subjects chooses which remaining classes to attend and which assignments to finish, with clashes, one trip per
day on campus, known absences, hours per day and deadlines. Goals in strict order: subjects still at their minimum, assignments on time, a
few spare classes, fewer days on campus. **Workable** means every subject and every assignment that could be saved on its own is saved.

- Attendance alone is separable: with no clashes or shared hours, `termPlan` already solves each subject and an optimiser adds nothing.
- Work alone, with attendance fixed, is one machine with a common start; Moore-Hodgson is exact.
- Coupling comes from clashes, the shared trip, and classes taking hours from work before a deadline. Leaving a needed class to a later day never
  hurts a term that goes to plan, which makes the exact search small, and is also why its plans are fragile.

### Prior art

- Minimising late jobs on one machine is solved by the [Hodgson-Moore algorithm](https://en.wikipedia.org/wiki/Single-machine_scheduling); weighted it is NP-hard.
  Release dates with preemption: [Lawler 1983](https://www2.eecs.berkeley.edu/Pubs/TechRpts/1983/6344.html), [overview](https://arxiv.org/pdf/2405.18789).
- Attendance calculators work subject by subject or on one total: [a "skip" calculator](https://onlineresult.in/tools/attendance-calculator/skip) from counts only;
  [BunkBar](https://apps.apple.com/us/app/bunkbar/id6760284757) adds a timetable and a recovery planner. Neither page mentions clashes, travel or assignments.
  An [assignment planner](https://depi.iu.edu/teams/student-outreach/gen_ai_project_showcase/assignment-planner.html) ranks work across courses without attendance. Three pages are not a market survey, so no claim of novelty is made.
- Planning help has failed in trials: [over 9,000 undergraduates](https://www.nber.org/papers/w25036) got a planning module or reminders with no effect on
  grades, credits or retention; [another randomised trial](https://digital.library.adelaide.edu.au/items/7b2d6a24-5537-4cb1-9690-398ea8360700) found no effect on start time or performance. A better plan is not a better result.

### Method

900 fictional terms (300 each easy, tight, overloaded; on average 6.5 subjects, 85 classes left, 13 assignments), all methods on the same terms. Baselines: B0 warning
only; B1 attend until safe, assignments in list order; B2 tightest slack first; **B3 attend until safe, assignments by due date (what the app shows
today)**; L latest classes that suffice. Candidates: C1R exact search with spare classes; C2R day-toggling heuristic; C3 "go to class unless the plan
says it costs something" (amendment 1); C4 attends as B3 and only picks the assignments that fit (amendment 1).
Correctness: the exact search equals exhaustive search on all 400 small terms, and no plan of the 900 broke a constraint.

### Results: the term goes as known

Workable terms, percent. Differences in points with 95% bootstrap intervals.

| Method | Easy | Tight | Overloaded | All | Against B3 | Subjects lost | Late |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B0 warning only | 23.0 | 3.3 | 0.3 | 8.9 | | 1.02 | 2.88 |
| B1 until safe, list order | 5.3 | 0.3 | 0.3 | 2.0 | | 0.17 | 3.73 |
| B2 tightest slack | 53.7 | 11.0 | 9.0 | 24.6 | | 0.15 | 2.36 |
| **B3 today** | 62.0 | 33.0 | 22.3 | 39.1 | | 0.17 | 1.26 |
| L latest that suffice | 67.3 | 46.0 | 27.7 | 47.0 | | 0.25 | 0.87 |
| **C1R exact** | 85.0 | 59.0 | 36.0 | 60.0 | **+20.9 (18.2 to 23.6)** | 0.09 | 0.53 |
| C2R heuristic | 84.7 | 58.7 | 36.0 | 59.8 | +20.7 (18.0 to 23.3) | 0.10 | 0.53 |
| C3 go unless | 85.0 | 58.7 | 35.0 | 59.6 | +20.4 (17.8 to 23.1) | 0.09 | 0.53 |
| C4 work only | 62.0 | 33.0 | 22.0 | 39.0 | -0.1 (-0.3 to 0.0) | 0.17 | 0.93 |

By difficulty C1R gains 23.0 (18.3 to 27.7), 26.0 (21.0 to 31.0) and 13.7 (10.0 to 17.7) points. Against the best simple rule (L) it gains 13.0 (10.9 to 15.2).
In 40% of terms it found no workable plan either; the search was proven complete in 892 of 900 (all 900 with the 1 second limit).

**Where the gain comes from.** Points lost when the planner ignores one part: clashes -6.9, work -5.7, travel -4.9. Gain over B3 when the
term itself has no such part (300 terms): no clashes +22.0, no travel +13.7, no work +4.7 (2.3 to 7.3). So most of it is trading class hours against deadlines, not
attendance. The simple rule L gets 7.9 of the 20.9 points with no optimiser.

### Results: trying to break it

300 other terms, replanned every morning. Workable percent, then subjects lost per term.

| World | B3 | C1R | C3 | C1R against best baseline | C1R more subjects lost than B3 | C3 more subjects lost than B3 |
| --- | --- | --- | --- | --- | --- | --- |
| Real effort 0.5 to 1.5 of estimate | 38.3 / 0.17 | 53.3 / 0.10 | 44.0 / 0.10 | +9.7 (5.7 to 13.7) | -0.07 (-0.10 to -0.04) | -0.07 (-0.10 to -0.04) |
| 10% of classes cancelled | 36.7 / 0.40 | 45.3 / 0.44 | 47.0 / 0.42 | +8.7 (5.0 to 12.3) | +0.04 (0.00 to 0.08) | +0.01 (-0.01 to 0.04) |
| Absent on 10% of days | 13.3 / 1.33 | 14.7 / 1.77 | 18.0 / 1.39 | +1.3 (-2.0 to 4.7) | **+0.44 (0.36 to 0.53)** | +0.06 (0.02 to 0.10) |
| Absent on 20% of days | 5.0 / 2.24 | 4.0 / 2.90 | 6.0 / 2.37 | -1.0 (-3.7 to 1.3) | **+0.65 (0.56 to 0.76)** | +0.13 (0.08 to 0.17) |
| **Combined** (effort, 15% absent, 10% cancelled) | 8.0 / 1.79 | 5.3 / 2.42 | 8.0 / 1.88 | **-2.7 (-5.3 to -0.3)** | **+0.63 (0.54 to 0.72)** | **+0.09 (0.05 to 0.13)** |

- **The baseline wins** in the combined world: some baseline was workable and C1R was not in 15 of 300 terms, the reverse in 4; C1R lost more subjects than B3 in 132 terms, fewer in 1.
- Replanning did not rescue it: keeping the first plan gave 8.3% workable and 2.26 lost, against 5.3% and 2.42 when replanned. Each new plan again leaves classes for later.
- The spare classes help (C1 without them loses 3.16) but 15% is not enough when 85% attendance is required and 15% of days are missed.
- What survives: fewer late assignments (combined: C1R -0.59, C3 -0.34, C4 -0.21 a term, all intervals below 0). C4 does that at no attendance cost, but does not raise workable terms.

### Bar

| Condition (98.3% intervals) | C1R | C3 |
| --- | --- | --- |
| 1. At least +10 points on B3, lower bound at least +5 | pass, +20.9 (17.7 to 24.2) | pass, +20.4 (17.3 to 23.7) |
| 2. At least +5 on the best simple rule, lower bound above 0 | pass, +13.0 (10.4 to 15.7) | pass, +12.6 (9.9 to 15.2) |
| 3a. Combined world: lower bound above 0 against the best baseline | **fail**, -2.7 (-6.0 to 0.3) | **fail**, 0.0 |
| 3b. Combined world: at most 0.05 more subjects lost (upper bound) | **fail**, 0.74 | **fail**, 0.13 |
| 4. Runtime p95 at most 250 ms, max 2,000 ms; no violation or mismatch | pass | pass |

Runtime in Node, one plan, by stratum: C1R p50 2.0 to 4.9 ms, p95 12.7 to 33.3 ms, max 674 ms. C2R p95 at most 18.1 ms, max 69 ms.

### Limits

- Generator ranges, clash rate, travel and hours are assumptions, not SIT data. B0 to B3 are rules, not observed students. All work can start today and gaps between classes count as usable time.
- Workable is strict: one lost subject or late assignment fails the term. In the combined world every method is near the floor (at most 8.3%), so 3a had little room to
  pass; 3b does not have that problem and fails clearly.
- Absences are independent between days. A long illness, or a day off that could be predicted, was not tested.
- C3 and C4 were thought of after seeing development terms; confirmatory seeds were untouched until amendment 1 was committed.

### Next honest step

Do not show a plan that tells a student to skip a class. If this is taken up again, test on new seeds a planner that carries the absence risk
in the attendance goal itself (enough classes early to stay safe with a stated probability), with the same bar. Before that, take real absence rates, clash counts and assignment load from records the college
allows, because the result turns on the absence rate.

## 2. Exam seating (descriptive)

`layoutSeats` (`lib/exam-seating-layout.ts`) against its roll-order baseline and a manual method: column by column, the next column always the largest other
paper. 200 generated slots, 60 to 600 students, 1 to 5 papers, seats for 1.05 to 2.0 times the students. Same-paper pairs per 100 students, 95% interval.

| | Side by side | Front and back | Rooms | Slots with no side pair |
| --- | --- | --- | --- | --- |
| layoutSeats, all 200 | 5.4 (3.6 to 7.4) | 6.8 (4.7 to 9.1) | 8.8 | 156 |
| Columns by hand | 21.2 (16.7 to 25.8) | 83.7 (83.5 to 83.9) | 8.6 | 78 |
| Roll order | 82.1 (81.8 to 82.4) | 78.4 (77.4 to 79.3) | 8.6 | 0 |
| layoutSeats, 156 slots with 2 to 5 papers | 0.3 (0.1 to 0.6) | 0.4 (0.1 to 1.0) | 7.9 | 150 |
| Columns by hand, same slots | 4.2 (2.8 to 5.9) | 83.5 (83.3 to 83.7) | 8.7 | 78 |

- Never more side-by-side pairs than either baseline in any slot. On 200 small rooms the side-by-side count equals the proven minimum in all 200 (expected: at least 95%), and both counts in 199; the other has 2 more front/back pairs.
  The minimum comes from a search over every arrangement. It says nothing about large halls, where the distance is unknown.
- Weak spots. In 59 of 200 slots it uses more rooms than the column method, mostly with one paper (12.2 rooms against 8.3), where spreading out is the only way to separate people; more rooms need more invigilators.
  Runtime p50 11 ms, p95 436 ms, max 689 ms on a shared machine.
- The one-paper comparison is unfair to people: anyone seating by hand would leave empty columns. Read the 2 to 5 paper rows. No seats were closed or reserved as easy to reach here.
- [An earlier system](https://journals.abuad.edu.ng/index.php/ajerd/article/download/247/218) seats by greedy graph colouring and reports no neighbour counts or runtime. Fewer neighbours is not shown to mean less copying.

**Decision:** keep `layoutSeats`; when one paper needs extra rooms, show the office the room cost of the separation. No invention claim.

## Run it again

`npx tsx research/ascension/recovery/run.ts <nominal|disturbed|runtime> <easy|tight|overloaded>`, then `analyse.ts`, and `seating.ts`. Simulations repeat exactly; timings do not.
Tests: `npx tsx --test tests/recovery-planner.test.ts`.
