-- Retiring a weekly bus service can also cancel the trips that were already made for it (the office chooses, lib/transport/retire-service.ts).
-- The mark says why such a trip was cancelled, so that it can run again when the office adds the service back with another time or bus.
-- Additive: the previous build never sets or reads it.
ALTER TABLE transport_trip ADD COLUMN retired_with_service boolean NOT NULL DEFAULT false;
GRANT SELECT (retired_with_service), INSERT (retired_with_service), UPDATE (retired_with_service) ON transport_trip TO nexus_app;
