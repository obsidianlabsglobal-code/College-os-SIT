INSERT INTO club_template (id,category_id,label) VALUES ('student-leadership','service','Student leadership organization');
ALTER TABLE club_grant ADD COLUMN valid_from timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN valid_until timestamptz,
  ADD CHECK (valid_until IS NULL OR (kind='officer' AND valid_until>valid_from));
UPDATE club_grant SET valid_from=granted_at;

CREATE TABLE club_recognition_policy (
  institution_id uuid REFERENCES institution, revision integer NOT NULL,
  requirements text NOT NULL CHECK (char_length(btrim(requirements)) BETWEEN 1 AND 3000),
  minimum_founders int NOT NULL CHECK (minimum_founders BETWEEN 1 AND 6),
  elections_allowed boolean NOT NULL,
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (institution_id,revision)
);
ALTER TABLE club_proposal ADD COLUMN policy_revision integer,
  ADD FOREIGN KEY (institution_id,policy_revision) REFERENCES club_recognition_policy;

CREATE TABLE club_founder_invite (
  institution_id uuid NOT NULL, proposal_id uuid NOT NULL, account_id text NOT NULL REFERENCES "user",
  initial_officer boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), accepted_at timestamptz, withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,proposal_id,account_id),
  FOREIGN KEY (institution_id,proposal_id) REFERENCES club_proposal,
  CHECK (num_nonnulls(accepted_at,withdrawn_at) <= 1)
);

CREATE TABLE club_governance_record (
  institution_id uuid NOT NULL, club_id uuid NOT NULL, approved_at timestamptz NOT NULL DEFAULT now(),
  reviewer_id text NOT NULL REFERENCES "user", founding_lead_id text NOT NULL REFERENCES "user",
  policy_revision integer, effective_rules text NOT NULL, review_note text,
  PRIMARY KEY (institution_id,club_id),
  FOREIGN KEY (institution_id,club_id) REFERENCES club,
  FOREIGN KEY (institution_id,policy_revision) REFERENCES club_recognition_policy
);

CREATE TABLE club_election (
  institution_id uuid NOT NULL, club_id uuid NOT NULL, id uuid DEFAULT gen_random_uuid(),
  policy_revision integer NOT NULL, proposed_by text NOT NULL REFERENCES "user", title text NOT NULL,
  opens_at timestamptz NOT NULL, closes_at timestamptz NOT NULL, approved_by text REFERENCES "user",
  approved_at timestamptz, closed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,club_id) REFERENCES club,
  FOREIGN KEY (institution_id,policy_revision) REFERENCES club_recognition_policy,
  CHECK (closes_at>opens_at),
  CHECK ((approved_by IS NULL AND approved_at IS NULL) OR (approved_by IS NOT NULL AND approved_at IS NOT NULL AND approved_by<>proposed_by))
);
CREATE TABLE club_election_candidate (
  institution_id uuid NOT NULL, election_id uuid NOT NULL, account_id text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,election_id,account_id), FOREIGN KEY (institution_id,election_id) REFERENCES club_election
);
CREATE TABLE club_election_ballot (
  institution_id uuid NOT NULL, election_id uuid NOT NULL, voter_id text NOT NULL REFERENCES "user", candidate_id text NOT NULL,
  PRIMARY KEY (institution_id,election_id,voter_id),
  FOREIGN KEY (institution_id,election_id,candidate_id) REFERENCES club_election_candidate
);
GRANT SELECT,INSERT ON club_recognition_policy,club_governance_record,club_founder_invite,club_election,club_election_candidate,club_election_ballot TO nexus_app;
GRANT UPDATE (policy_revision) ON club_proposal TO nexus_app;
GRANT UPDATE (accepted_at,withdrawn_at) ON club_founder_invite TO nexus_app;
GRANT UPDATE (approved_at,approved_by,closed_at) ON club_election TO nexus_app;
