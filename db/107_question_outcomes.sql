-- FC-008: each question version names the approved course outcomes it assesses. Rows are written with the version and never changed.
CREATE TABLE bank_question_outcome (
  institution_id uuid NOT NULL,
  question_id uuid NOT NULL,
  version integer NOT NULL,
  course_outcome_id uuid NOT NULL,
  PRIMARY KEY (institution_id,question_id,version,course_outcome_id),
  FOREIGN KEY (institution_id,question_id,version) REFERENCES bank_question_version ON DELETE CASCADE, -- cleanup only; nexus_app cannot delete
  FOREIGN KEY (institution_id,course_outcome_id) REFERENCES course_outcome
);
GRANT SELECT, INSERT ON bank_question_outcome TO nexus_app;
