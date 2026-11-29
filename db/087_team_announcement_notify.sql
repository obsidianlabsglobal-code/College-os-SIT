-- SP-019: tell a team's selected players about a new coach announcement in their inbox. Same kind as other sports
-- notifications, so a student who mutes sports does not get it (SL-010).
INSERT INTO automation_rule (key,event_type,title,authority,workflow) VALUES
  ('sport-announcement-notify','sport.announcement_posted','Tell a team''s players about a new coach announcement','L3','sports');
