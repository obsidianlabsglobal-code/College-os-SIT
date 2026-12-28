-- A form that is sent twice is stored once. The page makes one key for each thing a person sends; the same key from the same person for the
-- same kind of form finds the first record instead of writing a second (lib/send-once.ts). The primary key is what makes two sends at the
-- same moment wait for each other. Only a fingerprint of what was sent is kept, never the words. A person's rows go after 30 days.
CREATE TABLE form_send (
  institution_id uuid NOT NULL REFERENCES institution,
  account_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 60),
  send_key uuid NOT NULL,
  fingerprint text NOT NULL CHECK (length(fingerprint)=64),
  entity_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,account_id,operation,send_key)
);
GRANT SELECT, INSERT, DELETE ON form_send TO nexus_app;
GRANT UPDATE (entity_id) ON form_send TO nexus_app;
