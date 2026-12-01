-- AGST-005: the office records how many seats each offering has. The catalog and course discovery compare it with the
-- current student roster, so students see seats left. A missing limit means the office has not recorded one.
ALTER TABLE offering ADD COLUMN seat_limit integer CHECK (seat_limit IS NULL OR seat_limit BETWEEN 1 AND 1000);
GRANT UPDATE (seat_limit) ON offering TO nexus_app;
