-- AI-019: each Ask AURA answer is stored as a run: the question, the answer exactly as shown (records and quoted
-- sentences, no model), the reader version, and every approved policy version it cited. Runs are read back only by the
-- person who asked, in the role they asked in, while that membership is active.
CREATE TABLE aura_ask_run (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id text NOT NULL REFERENCES "user",
  actor_role text NOT NULL,
  question text NOT NULL CHECK (char_length(btrim(question)) BETWEEN 2 AND 200),
  reader_version integer NOT NULL CHECK (reader_version > 0),
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers)='array'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE INDEX aura_ask_run_owner ON aura_ask_run (institution_id,actor_id,created_at DESC);
CREATE TABLE aura_ask_citation (
  institution_id uuid NOT NULL,
  run_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  version integer NOT NULL,
  PRIMARY KEY (institution_id,run_id,policy_id),
  FOREIGN KEY (institution_id,run_id) REFERENCES aura_ask_run,
  FOREIGN KEY (institution_id,policy_id,version) REFERENCES policy_version (institution_id,policy_id,version)
);
GRANT SELECT, INSERT ON aura_ask_run, aura_ask_citation TO nexus_app;
