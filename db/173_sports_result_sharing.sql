-- SP-021: the receiving office explicitly issues a short-lived, single-use invitation; only minimal fixture snapshots cross colleges.
CREATE TABLE sport_result_invitation (
 digest bytea PRIMARY KEY CHECK (octet_length(digest)=32), recipient_id uuid NOT NULL REFERENCES institution,
 expires_at timestamptz NOT NULL, used_at timestamptz, issued_by text NOT NULL REFERENCES "user"
);
CREATE TABLE sport_shared_result (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sender_id uuid NOT NULL, recipient_id uuid NOT NULL REFERENCES institution,
 fixture_id uuid NOT NULL, fixture_label text NOT NULL, result_label text NOT NULL, submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 revoked_at timestamptz, CHECK (sender_id<>recipient_id), FOREIGN KEY (sender_id,fixture_id) REFERENCES sport_fixture
);
CREATE UNIQUE INDEX sport_active_result_share ON sport_shared_result(sender_id,recipient_id,fixture_id) WHERE revoked_at IS NULL;
GRANT SELECT,INSERT ON sport_result_invitation,sport_shared_result TO nexus_app;
GRANT UPDATE (used_at) ON sport_result_invitation TO nexus_app;
GRANT UPDATE (revoked_at) ON sport_shared_result TO nexus_app;
