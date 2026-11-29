-- DH-013: a corrective action is an improvement action raised by the course's HOD against one approved course outcome of an
-- offering that needs support, keeping the attainment level it had when raised. Progress and closure use the improvement flow.
CREATE TABLE outcome_corrective_action (
  institution_id uuid NOT NULL,
  action_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  course_outcome_id uuid NOT NULL,
  level_raised smallint NOT NULL CHECK (level_raised BETWEEN 0 AND 3),
  percent_raised smallint NOT NULL CHECK (percent_raised BETWEEN 0 AND 100),
  PRIMARY KEY (institution_id,action_id),
  FOREIGN KEY (institution_id,action_id) REFERENCES improvement_action,
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  FOREIGN KEY (institution_id,course_outcome_id) REFERENCES course_outcome
);
CREATE INDEX outcome_corrective_action_offering ON outcome_corrective_action (institution_id,offering_id);
GRANT SELECT, INSERT ON outcome_corrective_action TO nexus_app;
