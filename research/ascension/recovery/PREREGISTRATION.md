# Preregistration: recovery planner (INV-003, programme C) and exam seating

Written 2026-12-24, before any solver, generator or runner existed. Everything below is fixed. Any later change is added under
"Amendments" with its reason and commit; confirmatory seeds are not touched before the last amendment. All instances are synthetic.
They show how algorithms behave under stated assumptions. They say nothing about what real students do or how they fare.

## 1. Question and hypothesis

A student is behind in several subjects and cannot do everything left in the term. Does a constraint-based planner find a workable
plan more often than the advice available today?

- H1: on the same generated terms, the planner's workable rate is higher than that of today's advice by at least 10 percentage points.
- H0 (what would refute it): the difference is smaller, or a simple rule does about as well.

**Workable** (yes or no for each term): every subject that could reach its minimum on its own still reaches it, and every assignment
that could be finished on its own is finished by its deadline. "On its own" ignores every other subject and assignment but keeps known
absences. A subject or assignment that is already lost is not held against anyone.

## 2. Exact problem

Time unit: half an hour. Days d = 1..D. Subject i has p_i attended, c_i counted, minimum m_i percent; its future sessions S_i all last
u_i. Assignment t needs e_t with last day l_t, all can be started today, may be split over days. H_d is the time available on day d
for classes, travel and work together; K is the round trip, paid once on each day with at least one class attended.

Variables: x_s in {0,1} attend session s; y_d in {0,1} travel on day d; r_i in {0,1} subject i kept; z_t in {0,1} assignment t on time;
w_td >= 0 work.

Hard constraints: x_s = 0 on a known absence day; x_s + x_s' <= 1 for overlapping sessions; x_s <= y_d;
sum(u x) + K y_d + sum_t w_td <= H_d; w_td = 0 after l_t; sum_d w_td >= e_t z_t; sum_{s in S_i} x_s >= a_i r_i, with a_i from
`termPlan` (lib/attendance-math.ts), which is the exam rule.

Objective, in strict order: (1) max sum r_i; (2) max sum z_t; (3) min sum y_d. Evenness is reported (highest day load), not optimised.
**Reserve version (C1R):** between (2) and (3), ask for ceil(15% of a_i) more classes where they exist, in all subjects at once, only if
(1) and (2) stay the same. This is an addition to the literal objective, made because a plan with nothing spare is expected to break.

What is separable: with no clashes, no travel, hours that always fit and no work, each subject is solved alone by `termPlan`; an
optimiser adds nothing. With attendance fixed, the work alone is one machine with a common start and Moore-Hodgson solves it. Coupling
comes from (a) clashes, (b) the shared trip, (c) hours that classes take from work before a deadline. With no trip and no clash,
"attend the latest classes that suffice" is already optimal, so an optimiser can only beat that rule through (a) and (b).

## 3. Methods compared (same terms, day by day, no look-ahead for baselines)

- B0 warning only: attends each class with probability equal to the past attendance rate until the subject is below its minimum, then
  attends all of it in calendar order. Starts an assignment only in its last 3 days, earliest deadline first.
- B1 today's attendance advice: attends every class of a subject, in calendar order, until `termPlan` says it is safe. Remaining time
  goes to assignments in subject order.
- B2 tightest slack: each day ranks needed classes and assignments together by slack (spare classes, or spare hours, relative to
  what is needed) and serves the tightest first. Work inside the day: tightest first.
- B3 = B1 with work by earliest deadline. **B3 is the main baseline**: the app shows both the attendance advice and work by due date.
- C1 exact search (dynamic programming with bounds, 1,000 ms limit, else its best plan so far, marked not proven); C1R as above.
- C2 heuristic: backwards construction plus repair by toggling days.
No method works on subjects or assignments that can no longer succeed. All use spare time on any unfinished assignment.

## 4. Generator (fictional)

Per term: 3 to 6 weeks left, 5 or 6 teaching days; 5 to 8 subjects, 1 or 2 of them labs (one 2-hour session a week), others 3 or 4
one-hour sessions; hours 9 to 1 and 2 to 5; no clash, except that with probability 0.3 one theory subject is a repeat course placed
without regard to the others. Minimum 85% (70% of terms) or 75%. Past: 5 to 10 weeks counted. Round trip 0, 1, 2 or 3 hours (equal
chance). Time per teaching weekday 10 to 13 h, Saturday and Sunday 6 to 10 h; with probability 0.2, one weekday each week has 4 h less.
Known absences: 0 to 3 teaching days with no classes and no work. Share of the remaining classes a subject still needs: "behind" when above the minimum itself.

| Stratum | Subjects behind | Share needed when behind | Work load rho |
| --- | --- | --- | --- |
| easy | 2 | minimum to 1.00 | 0.2 to 0.4 |
| tight | 3 to 5 | minimum to 1.00 | 0.4 to 0.7 |
| overloaded | all but 1 | 0.90 to 1.08 (some already lost) | 0.7 to 1.1 |

Other subjects need 0.40 to the minimum. rho = total work / (all time to the end, less needed classes, less a trip every teaching day).
1 to 3 assignments a subject, sizes uniform 2 to 10 h then scaled to rho and rounded to half hours (at least 1 h); 2 to 4 are overdue
with a last acceptance day 2 to 7 days away, the rest are due uniformly from day 3 to D.

## 5. Measures, sample, seeds, analysis

- Primary: paired difference in workable rate, C1R minus B3, pooled over strata of equal size. Also by stratum.
- Secondary: subjects lost, assignments late, campus days, highest day load; share proven optimal; share of terms with any workable plan.
- 300 terms per stratum (900). Seeds 10001 to 10900 for confirmation; 1 to 999 for development and calibration only.
- 95% intervals: percentile bootstrap over terms, stratified, 10,000 resamples, seed 777.
- Runtime of one plan in Node on this machine: p50, p95, max.
- Correctness: C1 against exhaustive search on 400 small cases; every plan checked against the hard constraints by separate code.

Attempts to disprove it (100 terms per stratum, seeds 20001 to 20300, each term under one seeded world): real effort 0.5 to 1.5
times the estimate; unexpected absence on 10% and 20% of days (known that morning, no classes, no work); 10% of classes cancelled that
morning and not counted; and **combined** (effort, 15% absence, 10% cancelled). Planners replan each morning (limit 50 ms a day) and are
also run with their first plan kept. Cases where a baseline is workable and the planner is not are counted.
Ablation, nominal: planner blind to travel, to work, to clashes; "latest classes that suffice" with earliest deadline (rule L);
generator with travel, clashes or work removed.

## 6. Bar and stop rule

Adopt only if all hold:
1. C1R minus B3 at least +10 points pooled, lower bound at least +5.
2. C1R minus the best of B0 to B3 and rule L at least +5 points, lower bound above 0 (otherwise use the simple rule).
3. Combined disruption, replanned: C1R minus the best baseline has a lower bound above 0, and it loses at most 0.05 more reachable
   subjects per term than B3 (upper bound). Losing exam eligibility is the worst outcome, so this cannot be traded away.
4. p95 runtime at most 250 ms and maximum at most 2,000 ms; no constraint violated; no mismatch with exhaustive search.

Revise if 1 holds and any other fails. Stop if 1 fails. If C2 with reserve is within 2 points of C1R in both settings, prefer it.
One confirmatory run. No added terms, no change of measure after it. If a bug is found afterwards, both results are reported.

## 7. Second measurement: exam seating (descriptive)

`layoutSeats` against `rollOrderSeats` and a manual interleaved-column method (rooms in order, seats filled column by column, a paper
per column, neighbouring columns given different papers in turn while two remain, easy seats ignored). 200 slots, seeds 30001 to 30200: 1 to 5
papers, 60 to 600 students, rooms of 5 to 8 rows by 4 to 8 seats, enough rooms for 1.05 to 2.0 times the students. Measures: same-paper
pairs side by side and front/back per 100 students, rooms used, runtime. Small cases, seeds 31001 to 31200: one room of 6 to 16 seats,
1 to 3 papers, against the proven minimum by exhaustive search (side by side first, then front/back).
Expected: no slot with more side-by-side pairs than either baseline; the proven side-by-side minimum in at least 95% of small cases.

## Amendments

**Amendment 1 (2026-12-24, after development on seeds 1 to 1,300 only (1,000 to 1,300 for timing), before any confirmatory seed was run).** The bar in section 6 and the decision on C1R
do not change.

- What development showed: C1R is far ahead on undisturbed terms, but under the combined disturbance it loses more subjects than B3
  (about 2.4 against 1.8 a term on 300 development terms), because it leaves classes to later days. C1R is therefore expected to fail condition 3.
- Added candidate C3, "go unless it costs you": each morning attend today's needed classes as B3 does if the exact plan for the rest of the term then
  still keeps as many subjects and assignments; otherwise follow the plan for today. Same bar as C1R. On development terms it
  matched C1R undisturbed and came close to B3 on subjects lost when disturbed; it is not clear that it stays inside the 0.05 margin.
- Added C4, "choose the work, not the classes": attends exactly as B3, and puts first the assignments that Moore-Hodgson says fit. It cannot raise the
  workable rate much (earliest deadline first already finishes everything whenever everything fits), so it cannot meet the bar. It is
  there to show how much of the gain in late assignments needs no attendance advice at all.
- With three candidates, intervals used for condition 1 to 3 are 98.3% (Bonferroni) for C1R and C3. 95% intervals are reported too.
- "Best baseline" is the best on the confirmatory data itself, which can only make the bar harder.
- So that results do not depend on how busy the machine is, simulations limit the search by states (20,000) and not by time. Runtime is
  measured separately with the 1,000 ms limit. On undisturbed terms C1R, C1, C2 and the blind planners follow their first plan; C3
  decides daily. In disturbed terms C1 and C2 are also replanned daily.
- Two of B0's own rules override the general ones in section 3: it may attend more classes than it needs, and it idles when nothing is due within 3 days.
