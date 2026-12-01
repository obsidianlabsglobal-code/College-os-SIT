-- PL-006: revision scheduled from the student's own evidence. A study block may keep a reference to the evidence that
-- prompted it: the student's own weak practice-quiz attempt, or one of their own course outcomes whose published marks are
-- below the attainment line. The note records, in plain words, what the evidence said when the session was planned.
-- Evidence belongs to the same student and the same institution as the block (owner-scoped keys, as in 093).
ALTER TABLE quiz_attempt ADD UNIQUE (institution_id, student_id, id);

ALTER TABLE study_block
  ADD COLUMN evidence_kind text CHECK (evidence_kind IN ('quiz','outcome')),
  ADD COLUMN evidence_offering_id uuid,
  ADD COLUMN evidence_attempt_id uuid,
  ADD COLUMN evidence_outcome_id uuid,
  ADD COLUMN evidence_percent integer CHECK (evidence_percent BETWEEN 0 AND 100),
  ADD COLUMN evidence_note text CHECK (length(btrim(evidence_note)) BETWEEN 1 AND 500),
  ADD FOREIGN KEY (institution_id, evidence_offering_id) REFERENCES offering,
  ADD FOREIGN KEY (institution_id, student_id, evidence_attempt_id) REFERENCES quiz_attempt (institution_id, student_id, id),
  ADD FOREIGN KEY (institution_id, evidence_outcome_id) REFERENCES course_outcome,
  ADD CONSTRAINT study_block_evidence_shape CHECK (
    (evidence_kind IS NULL AND evidence_offering_id IS NULL AND evidence_attempt_id IS NULL AND evidence_outcome_id IS NULL
      AND evidence_percent IS NULL AND evidence_note IS NULL)
    OR (evidence_kind = 'quiz' AND evidence_offering_id IS NOT NULL AND evidence_attempt_id IS NOT NULL AND evidence_outcome_id IS NULL
      AND evidence_percent IS NOT NULL AND evidence_note IS NOT NULL)
    OR (evidence_kind = 'outcome' AND evidence_offering_id IS NOT NULL AND evidence_attempt_id IS NULL AND evidence_outcome_id IS NOT NULL
      AND evidence_percent IS NOT NULL AND evidence_note IS NOT NULL));

CREATE INDEX study_block_evidence_attempt ON study_block (institution_id, student_id, evidence_attempt_id) WHERE evidence_attempt_id IS NOT NULL;
CREATE INDEX study_block_evidence_outcome ON study_block (institution_id, student_id, evidence_offering_id, evidence_outcome_id) WHERE evidence_outcome_id IS NOT NULL;
