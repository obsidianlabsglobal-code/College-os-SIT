-- Bus alerts (11 Dec): the heads-up 15, 10, 5 and 2 minutes before a rider's bus reaches their stop, from the live estimate
-- of an active trip (lib/transport/bus-alerts.ts). One row per alert sent, so each threshold goes at most once per person,
-- per trip and per rider they follow: a rider follows their own stop (rider_id = account_id), a linked parent their child's.
-- Written in the same transaction as the bus position that triggered it. Named 999_zzzzzzzzzz_ to sort after the push keys.
CREATE TABLE transport_bus_countdown (
  institution_id uuid NOT NULL REFERENCES institution,
  trip_id uuid NOT NULL,
  account_id text NOT NULL REFERENCES "user",
  rider_id text NOT NULL REFERENCES "user",
  threshold smallint NOT NULL CHECK (threshold IN (15,10,5,2)),
  minutes_left smallint NOT NULL CHECK (minutes_left BETWEEN 0 AND 20),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,trip_id,account_id,rider_id,threshold),
  FOREIGN KEY (institution_id,trip_id) REFERENCES transport_trip ON DELETE CASCADE
);
GRANT SELECT, INSERT ON transport_bus_countdown TO nexus_app;

-- A linked parent's bus alert is a phone wake-up too: the background worker checks, before waking, that the parent still
-- holds a link at the college (lib/push.ts deliverPush). Only these columns; never the guardian's email or name.
GRANT SELECT (institution_id,guardian_id,ended_at) ON guardian_link TO nexus_worker;
