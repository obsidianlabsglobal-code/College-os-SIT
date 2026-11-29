-- OP-009: rooms are allocated under a recorded policy. A room has an optional type (classroom, lab, seminar hall, auditorium) and
-- seats; a room or lab request states how many people are expected. On approval the office may assign another room, which must
-- be of the same type as the one asked for (where that has a type), seat everyone expected, and be free of classes, approved
-- bookings and confirmed events in the slot. The room first asked for is kept.
ALTER TABLE campus_resource ADD COLUMN room_type text CHECK (room_type IN ('classroom','lab','seminar_hall','auditorium')),
  ADD CONSTRAINT campus_resource_room_type_kind CHECK (kind = 'room' OR room_type IS NULL);
GRANT UPDATE (capacity,room_type) ON campus_resource TO nexus_app;

ALTER TABLE facility_booking ADD COLUMN expected_attendance integer CHECK (expected_attendance BETWEEN 1 AND 5000),
  ADD COLUMN requested_resource_id uuid,
  ADD FOREIGN KEY (institution_id,requested_resource_id) REFERENCES campus_resource,
  ADD CONSTRAINT facility_booking_reallocated CHECK (requested_resource_id IS NULL OR (requested_resource_id <> resource_id AND state IN ('approved','cancelled')));
GRANT UPDATE (resource_id,requested_resource_id) ON facility_booking TO nexus_app;
