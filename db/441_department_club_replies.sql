CREATE TABLE club_department_reply (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  note_id uuid NOT NULL,
  author_id text NOT NULL REFERENCES "user",
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,note_id) REFERENCES club_department_note
);
CREATE INDEX club_department_reply_note ON club_department_reply (institution_id,note_id,created_at DESC,id);
GRANT SELECT,INSERT ON club_department_reply TO nexus_app;
