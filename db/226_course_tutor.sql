-- PL-001, PL-002: course tutor. Students and teachers ask a question against the course materials they can currently
-- open; passages are found by keyword retrieval and cited. Teachers write concept explanations for a course they teach
-- and link them to the course's own materials. A student may keep a question privately; only cited references are kept,
-- and they are re-checked against current access each time the saved question is opened.
CREATE TABLE concept_note (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  author_id text NOT NULL REFERENCES "user",
  concept text NOT NULL CHECK (length(btrim(concept)) BETWEEN 1 AND 120),
  explanation text NOT NULL CHECK (length(btrim(explanation)) BETWEEN 1 AND 4000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  CHECK (withdrawn_at IS NULL OR published_at IS NOT NULL)
);
CREATE INDEX concept_note_offering ON concept_note (institution_id,offering_id,concept);

CREATE TABLE concept_note_source (
  institution_id uuid NOT NULL,
  note_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  PRIMARY KEY (institution_id,note_id,resource_id),
  FOREIGN KEY (institution_id,note_id) REFERENCES concept_note,
  FOREIGN KEY (institution_id,resource_id) REFERENCES course_resource
);

CREATE TABLE tutor_question (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  role text NOT NULL CHECK (role IN ('student','faculty')),
  offering_id uuid,
  kind text NOT NULL CHECK (kind IN ('question','concept')),
  question text NOT NULL CHECK (length(btrim(question)) BETWEEN 2 AND 500),
  citations jsonb NOT NULL CHECK (jsonb_typeof(citations)='array' AND jsonb_array_length(citations) <= 10),
  written text CHECK (written IS NULL OR length(btrim(written)) BETWEEN 1 AND 4000),
  written_citations jsonb CHECK (written_citations IS NULL OR (jsonb_typeof(written_citations)='array' AND jsonb_array_length(written_citations) BETWEEN 1 AND 10)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  CHECK ((written IS NULL) = (written_citations IS NULL))
);
CREATE INDEX tutor_question_owner ON tutor_question (institution_id,account_id,created_at DESC);

GRANT SELECT, INSERT ON concept_note, concept_note_source, tutor_question TO nexus_app;
GRANT UPDATE (concept, explanation, revision, updated_at, published_at, withdrawn_at) ON concept_note TO nexus_app;
GRANT DELETE ON concept_note_source, tutor_question TO nexus_app;
