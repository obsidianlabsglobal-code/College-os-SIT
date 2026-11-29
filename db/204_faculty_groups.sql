-- FC-024 / CL-005 (CLUBVERSE slice 5): restricted faculty groups. A teacher creates a group and invites colleagues;
-- an invitation must be accepted before it expires. Only active members read posts and drafts. Department heads and
-- the office can list group names, never their content.
CREATE TABLE faculty_group (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 1000),
  owner_id text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE UNIQUE INDEX faculty_group_name ON faculty_group (institution_id,lower(btrim(name)));

-- One row per person and group. Re-inviting someone who declined, left or let an invitation expire reopens the row.
CREATE TABLE faculty_group_member (
  institution_id uuid NOT NULL,
  group_id uuid NOT NULL,
  account_id text NOT NULL REFERENCES "user",
  state text NOT NULL CHECK (state IN ('invited','active','declined','removed')),
  invited_by text NOT NULL REFERENCES "user",
  invited_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  joined_at timestamptz,
  ended_at timestamptz,
  PRIMARY KEY (institution_id,group_id,account_id),
  FOREIGN KEY (institution_id,group_id) REFERENCES faculty_group,
  CHECK ((state = 'invited') = (expires_at IS NOT NULL)),
  CHECK (state <> 'active' OR joined_at IS NOT NULL),
  CHECK ((state IN ('declined','removed')) = (ended_at IS NOT NULL))
);
CREATE INDEX faculty_group_member_account ON faculty_group_member (institution_id,account_id) WHERE state IN ('invited','active');

CREATE TABLE faculty_group_post (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL,
  author_id text NOT NULL REFERENCES "user",
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,group_id) REFERENCES faculty_group
);
CREATE INDEX faculty_group_post_group ON faculty_group_post (institution_id,group_id,created_at DESC);

GRANT SELECT, INSERT ON faculty_group, faculty_group_member, faculty_group_post TO nexus_app;
GRANT UPDATE (state,invited_by,invited_at,expires_at,joined_at,ended_at) ON faculty_group_member TO nexus_app;
