-- Reminders and alerts that waited (quiet hours, "due soon") also leave when anybody opens a page, not only with the nightly run or the next
-- change (lib/quick-alerts.ts). One column: when the server last looked for due work, so many people and many servers look once together.
ALTER TABLE quick_alert_pass ADD COLUMN looked_at timestamptz;
GRANT UPDATE (looked_at) ON quick_alert_pass TO nexus_app;
