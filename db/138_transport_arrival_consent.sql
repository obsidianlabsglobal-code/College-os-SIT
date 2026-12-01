-- Rider consent for pickup proximity reminders is separate from notice language and phone delivery.
ALTER TABLE transport_rider_preference ADD COLUMN arrival_reminders boolean NOT NULL DEFAULT false;
GRANT UPDATE (arrival_reminders) ON transport_rider_preference TO nexus_app;
