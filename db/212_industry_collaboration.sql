-- CR-027: industry collaboration. The office proposes a collaboration with a partner record, naming which kinds of
-- record may be shared; the principal approves or declines it. Marks, attendance and personal details are never a
-- shareable kind. Students take part only after they consent, and may withdraw. Every disclosure the office makes is
-- logged (append-only) and checked against the approved kinds and current consent. NEXUS sends nothing to the partner.
CREATE TABLE industry_collaboration (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  scope text NOT NULL CHECK (length(btrim(scope)) BETWEEN 1 AND 2000),
  shareable_kinds text[] NOT NULL CHECK (cardinality(shareable_kinds) BETWEEN 1 AND 3
    AND shareable_kinds <@ ARRAY['participant_profile','project_summary','challenge_proposal']::text[]),
  ends_on date NOT NULL,
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','declined','closed')),
  proposed_by text NOT NULL REFERENCES "user",
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decision_note text CHECK (decision_note IS NULL OR length(btrim(decision_note)) BETWEEN 1 AND 500),
  decided_at timestamptz,
  closed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,partner_id) REFERENCES industry_partner,
  CHECK ((state = 'proposed') = (decided_at IS NULL)),
  CHECK ((state = 'closed') = (closed_at IS NOT NULL))
);

CREATE TABLE collaboration_participant (
  institution_id uuid NOT NULL,
  collaboration_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  state text NOT NULL DEFAULT 'invited' CHECK (state IN ('invited','consented','declined','withdrawn')),
  invited_by text NOT NULL REFERENCES "user",
  invited_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  responded_at timestamptz,
  PRIMARY KEY (institution_id,collaboration_id,student_id),
  FOREIGN KEY (institution_id,collaboration_id) REFERENCES industry_collaboration,
  CHECK ((state = 'invited') = (responded_at IS NULL))
);
CREATE INDEX collaboration_participant_student ON collaboration_participant (institution_id,student_id);

-- Append-only: the app may insert and read, never change or delete, what was shared.
CREATE TABLE industry_collaboration_share (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  collaboration_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('participant_profile','project_summary','challenge_proposal')),
  student_id text REFERENCES "user",
  proposal_id uuid,
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 1000),
  shared_by text NOT NULL REFERENCES "user",
  shared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,collaboration_id) REFERENCES industry_collaboration,
  FOREIGN KEY (institution_id,collaboration_id,student_id) REFERENCES collaboration_participant,
  FOREIGN KEY (institution_id,proposal_id) REFERENCES challenge_proposal,
  CHECK ((kind = 'participant_profile') = (student_id IS NOT NULL)),
  CHECK ((kind = 'challenge_proposal') = (proposal_id IS NOT NULL))
);
CREATE INDEX industry_collaboration_share_log ON industry_collaboration_share (institution_id,collaboration_id,shared_at DESC);

GRANT SELECT, INSERT ON industry_collaboration, collaboration_participant, industry_collaboration_share TO nexus_app;
GRANT UPDATE (state,decided_by,decision_note,decided_at,closed_at) ON industry_collaboration TO nexus_app;
GRANT UPDATE (state,invited_by,invited_at,responded_at) ON collaboration_participant TO nexus_app;
