-- Bible row 42 (editable time blocks): a student may move one of their own study blocks to another day or start time.
-- Only these two columns become updatable; ownership and the date window are checked in lib/study-plan-move.ts.
GRANT UPDATE (day, starts_at) ON study_block TO nexus_app;
