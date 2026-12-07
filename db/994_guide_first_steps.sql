-- ID-019: the "Start here" card on a staff member's Today, hidden for good per member, institution and role.
-- Replaces reading the guide.first_steps_hidden audit events as the record; the audit event is still written.
CREATE TABLE guide_first_steps (
  institution_id uuid NOT NULL REFERENCES institution,
  account_id text NOT NULL REFERENCES "user",
  role text NOT NULL CHECK (role IN ('student','faculty','hod','admin','principal','transport','driver')),
  hidden_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,account_id,role)
);
GRANT SELECT, INSERT ON guide_first_steps TO nexus_app;

-- Carry over choices already made: one row per member and role that hid the card before this table existed.
INSERT INTO guide_first_steps (institution_id,account_id,role,hidden_at)
SELECT m.institution_id, m.account_id, m.role, min(a.occurred_at)
FROM membership m JOIN audit_event a ON a.institution_id=m.institution_id AND a.entity_id=m.id
  AND a.action='guide.first_steps_hidden' AND a.actor_id=m.account_id
WHERE m.role IN ('student','faculty','hod','admin','principal','transport','driver')
GROUP BY m.institution_id, m.account_id, m.role
ON CONFLICT DO NOTHING;
