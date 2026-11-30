-- AGFT-005: a teacher of the course links a practice-quiz question to a question-bank topic, so first-try results can be
-- read by topic. One topic per question; the topic text is the bank's own spelling at the time of linking.
CREATE TABLE practice_question_topic (
  institution_id uuid NOT NULL,
  quiz_id uuid NOT NULL,
  position integer NOT NULL,
  topic text NOT NULL CHECK (length(btrim(topic)) BETWEEN 1 AND 120),
  tagged_by text NOT NULL REFERENCES "user",
  tagged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,quiz_id,position),
  FOREIGN KEY (institution_id,quiz_id,position) REFERENCES practice_question
);
GRANT SELECT, INSERT, DELETE ON practice_question_topic TO nexus_app;
GRANT UPDATE (topic, tagged_by, tagged_at) ON practice_question_topic TO nexus_app;
