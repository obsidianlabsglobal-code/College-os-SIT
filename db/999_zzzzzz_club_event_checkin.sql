-- Design Bible p22 QR sheet (11 Dec): self check-in for club events. Named 999_zzzzzz_ so it sorts after every earlier migration.
-- A registered student who opens the event's check-in code from the officer's screen records only that they arrived.
-- Participation stays unverified until a current club officer verifies it with evidence (club_registration.verified_at).
ALTER TABLE club_registration ADD COLUMN checked_in_at timestamptz;
GRANT UPDATE (checked_in_at) ON club_registration TO nexus_app;
