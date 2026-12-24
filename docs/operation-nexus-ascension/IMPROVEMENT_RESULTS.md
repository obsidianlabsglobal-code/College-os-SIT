# Measured results

Same work, same machine or same generated cases, before and after. Local measurements on fictional data; nothing here is measured at a college.

| What | Before (`dc2fd23e`) | After | Notes |
| --- | --- | --- | --- |
| Alerts handled by one nightly pass, 40 s budget | 10, whatever the queue | 160 of 160 waiting; 250 in 23 s with 10 ms added per database call | At least 16 times more per pass. The pass still runs once a night, so alerts are not faster |
| Same-paper neighbours per 100 students, 200 generated exam slots | 82.1 in roll order, 21.2 with columns arranged by hand | 5.4 (95% interval 3.6 to 7.4) | It used more rooms than the column method in 59 of 200 slots. There was no seating plan in the app before |
| "Can I miss this class?" questions, first run on 24 unseen wordings | refused | 22 answered correctly; 9 of 12 near-misses correctly left alone | All wordings written by us, not by students |
| 150 unseen questions about missing several classes, written by a helper that had not seen the code | 80 answered for the wrong number, nearly always one class | 3 on the first run (one for too few, one read "25% of the classes" as an aim, one for too many); the first two are corrected. Now 44 counted in full, 74 asked back, 10 told the limit, 22 not taken as attendance questions | Found by the independent tester; the wordings are kept as a test |
| Join two stops after riders have used them | refused by the database | works; earlier trips unchanged over 70 random sequences of 80 steps | |

## Worse or failed

| What | Result |
| --- | --- |
| Database statements to open the student home page | 33 before, 40 after. The new "What needs you" list reads the exam rule's plan |
| Study recovery planner (`RESEARCH_EXPERIMENTS.md`) | Failed its bar: ahead when the term goes as known, behind today's advice under illness and cancelled classes. Not in the app |
