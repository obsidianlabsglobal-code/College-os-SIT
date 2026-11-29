CREATE TABLE club_community_affiliation (
  institution_id uuid REFERENCES institution, account_id text REFERENCES "user",
  kind text CHECK (kind IN ('staff','alumni')),
  office_reference text NOT NULL, verified_by text NOT NULL REFERENCES "user", verified_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL, revoked_at timestamptz,
  PRIMARY KEY (institution_id,account_id,kind), CHECK (expires_at>verified_at)
);
CREATE INDEX club_affiliation_account ON club_community_affiliation (account_id,kind);
CREATE TABLE club_affiliate_community (
  institution_id uuid REFERENCES institution, id uuid DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('staff','alumni')), title text NOT NULL, purpose text NOT NULL,
  office_notice text NOT NULL, opened_by text NOT NULL REFERENCES "user", closed_at timestamptz,
  PRIMARY KEY (institution_id,id)
);
CREATE TABLE club_affiliate_member (
  institution_id uuid NOT NULL, community_id uuid NOT NULL, account_id text NOT NULL REFERENCES "user",
  joined_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz,
  PRIMARY KEY (institution_id,community_id,account_id), FOREIGN KEY (institution_id,community_id) REFERENCES club_affiliate_community
);
CREATE TABLE club_meeting (
  institution_id uuid NOT NULL, club_id uuid NOT NULL, id uuid DEFAULT gen_random_uuid(),
  title text NOT NULL, starts_at timestamptz NOT NULL, location text NOT NULL, agenda text NOT NULL,
  created_by text NOT NULL REFERENCES "user", minutes text, minutes_by text REFERENCES "user", recorded_at timestamptz, cancelled_at timestamptz,
  PRIMARY KEY (institution_id,id), UNIQUE (institution_id,club_id,id), FOREIGN KEY (institution_id,club_id) REFERENCES club,
  CHECK ((minutes IS NULL AND minutes_by IS NULL AND recorded_at IS NULL)
    OR (minutes IS NOT NULL AND minutes_by IS NOT NULL AND recorded_at IS NOT NULL AND cancelled_at IS NULL))
);
ALTER TABLE club_task ADD COLUMN meeting_id uuid, ADD FOREIGN KEY (institution_id,club_id,meeting_id) REFERENCES club_meeting (institution_id,club_id,id);

CREATE TABLE club_archive_record (
  institution_id uuid NOT NULL, club_id uuid NOT NULL, id uuid DEFAULT gen_random_uuid(),
  title text NOT NULL, kind text NOT NULL CHECK (kind IN ('decision','document','custody')), reference text NOT NULL,
  summary text NOT NULL, submitted_by text NOT NULL REFERENCES "user", submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by text REFERENCES "user", reviewed_at timestamptz, decision text CHECK (decision IN ('approved','declined')),
  PRIMARY KEY (institution_id,id), FOREIGN KEY (institution_id,club_id) REFERENCES club,
  CHECK ((reviewed_by IS NULL AND reviewed_at IS NULL AND decision IS NULL)
      OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND decision IS NOT NULL AND reviewed_by<>submitted_by))
);
CREATE TABLE club_achievement (
  institution_id uuid NOT NULL, club_id uuid NOT NULL, id uuid DEFAULT gen_random_uuid(), account_id text NOT NULL REFERENCES "user",
  event_id uuid, project_id uuid, title text NOT NULL, claimed_at timestamptz NOT NULL DEFAULT now(),
  checked_by text REFERENCES "user", checked_at timestamptz, decision text CHECK (decision IN ('verified','declined')),
  PRIMARY KEY (institution_id,id), FOREIGN KEY (institution_id,club_id) REFERENCES club,
  FOREIGN KEY (institution_id,event_id) REFERENCES club_event, FOREIGN KEY (institution_id,project_id) REFERENCES club_project,
  CHECK (num_nonnulls(event_id,project_id)=1),
  CHECK ((checked_by IS NULL AND checked_at IS NULL AND decision IS NULL)
      OR (checked_by IS NOT NULL AND checked_at IS NOT NULL AND decision IS NOT NULL AND checked_by<>account_id))
);
CREATE UNIQUE INDEX club_achievement_event_unique ON club_achievement (institution_id,event_id,account_id) WHERE event_id IS NOT NULL;
CREATE UNIQUE INDEX club_achievement_project_unique ON club_achievement (institution_id,project_id,account_id) WHERE project_id IS NOT NULL;
GRANT SELECT,INSERT ON club_community_affiliation,club_affiliate_community,club_affiliate_member,club_meeting,club_archive_record,club_achievement TO nexus_app;
GRANT UPDATE (office_reference,verified_by,verified_at,expires_at,revoked_at) ON club_community_affiliation TO nexus_app;
GRANT UPDATE (office_notice,closed_at) ON club_affiliate_community TO nexus_app;
GRANT UPDATE (joined_at,ended_at) ON club_affiliate_member TO nexus_app;
GRANT UPDATE (minutes,minutes_by,recorded_at,cancelled_at) ON club_meeting TO nexus_app;
GRANT UPDATE (reviewed_by,reviewed_at,decision) ON club_archive_record TO nexus_app;
GRANT UPDATE (checked_by,checked_at,decision) ON club_achievement TO nexus_app;
