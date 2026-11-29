-- PL-012: corrections a student makes to the inputs of their own learning suggestions. Suggestions themselves are
-- computed on every read from the student's own records; a correction marks a topic as already understood (hides every
-- suggestion from that input) or dismisses one suggestion. Either can be undone.
CREATE TABLE recommendation_correction (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  kind text NOT NULL CHECK (kind IN ('understood','dismissed')),
  input_key text NOT NULL CHECK (input_key ~ '^(outcome|quiz|deadline|plan|deck):[0-9a-f-]{32,36}$'),
  target_key text CHECK (target_key IS NULL OR target_key ~ '^(material|quiz|deck|plan|recovery|course):[0-9a-f-]{32,36}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  undone_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((kind = 'understood') = (target_key IS NULL)),
  CHECK (kind = 'dismissed' OR input_key ~ '^(outcome|quiz):')
);
CREATE UNIQUE INDEX recommendation_correction_live ON recommendation_correction
  (institution_id,student_id,kind,input_key,(coalesce(target_key,''))) WHERE undone_at IS NULL;
GRANT SELECT, INSERT ON recommendation_correction TO nexus_app;
GRANT UPDATE (undone_at) ON recommendation_correction TO nexus_app;
