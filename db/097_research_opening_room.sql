-- CR-029: a published opening can point to an existing campus room.
ALTER TABLE research_opening ADD COLUMN room_id uuid;
ALTER TABLE research_opening ADD FOREIGN KEY (institution_id,room_id) REFERENCES campus_resource;
GRANT UPDATE (room_id) ON research_opening TO nexus_app;
