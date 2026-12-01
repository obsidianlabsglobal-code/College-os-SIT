-- SP-013 and SP-014: office decisions on coach-led equipment and competition travel.
CREATE TABLE sport_kit_reservation (
 institution_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), team_id uuid NOT NULL,
 resource_id uuid NOT NULL, slot tstzrange NOT NULL CHECK (NOT isempty(slot) AND NOT lower_inf(slot) AND NOT upper_inf(slot)),
 requester_id text NOT NULL REFERENCES "user",
 state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','approved','declined','issued','returned')),
 loan_id uuid, note text, PRIMARY KEY (institution_id,id),
 FOREIGN KEY (institution_id,team_id) REFERENCES sport_team,
 FOREIGN KEY (institution_id,resource_id) REFERENCES campus_resource,
 FOREIGN KEY (institution_id,loan_id) REFERENCES custody_loan,
 EXCLUDE USING gist (institution_id WITH =,resource_id WITH =,slot WITH &&) WHERE (state IN ('approved','issued'))
);
CREATE TABLE sport_travel_request (
 institution_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), team_id uuid NOT NULL, fixture_id uuid NOT NULL,
 requester_id text NOT NULL REFERENCES "user",
 destination text NOT NULL CHECK (length(btrim(destination)) BETWEEN 1 AND 200),
 seats integer NOT NULL CHECK (seats BETWEEN 1 AND 100),
 depart_at timestamptz NOT NULL, return_at timestamptz NOT NULL, CHECK (depart_at < return_at),
 state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','approved','declined')),
 note text, PRIMARY KEY (institution_id,id),
 FOREIGN KEY (institution_id,team_id) REFERENCES sport_team,
 FOREIGN KEY (institution_id,fixture_id) REFERENCES sport_fixture
);
CREATE UNIQUE INDEX sport_travel_one_open ON sport_travel_request(institution_id,team_id,fixture_id) WHERE state IN ('requested','approved');
GRANT SELECT,INSERT ON sport_kit_reservation,sport_travel_request TO nexus_app;
GRANT UPDATE (state,note,loan_id) ON sport_kit_reservation TO nexus_app;
GRANT UPDATE (state,note) ON sport_travel_request TO nexus_app;
