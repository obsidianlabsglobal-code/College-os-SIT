-- A bus can run trips before the office knows its seats: seats and permitted riders are both empty or both set.
-- The existing range checks still apply when they are set (a NULL passes a CHECK).
ALTER TABLE transport_vehicle ALTER COLUMN seat_capacity DROP NOT NULL;
ALTER TABLE transport_vehicle ALTER COLUMN permitted_capacity DROP NOT NULL;
ALTER TABLE transport_vehicle ADD CONSTRAINT transport_vehicle_seats_both
  CHECK ((seat_capacity IS NULL) = (permitted_capacity IS NULL));
