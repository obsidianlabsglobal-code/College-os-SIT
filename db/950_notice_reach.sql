-- Notices for the live pilot: the principal can post (whole college, a department or a class); the office and a head of
-- department can address one class (section). Publishing tells the audience in the app (one inbox item per member, written by
-- the background worker from the notice.published audit event) and, when phone alerts are set up, wakes their phones.
ALTER TABLE notice ADD COLUMN section_id uuid,
  ADD FOREIGN KEY (institution_id,section_id) REFERENCES section;
ALTER TABLE notice DROP CONSTRAINT notice_author_role_check,
  ADD CONSTRAINT notice_author_role_check CHECK (author_role IN ('admin','hod','faculty','principal'));
-- One audience at most: whole college (none), a department, an offering, a class or (office only, db/111) a building.
ALTER TABLE notice DROP CONSTRAINT notice_check,
  ADD CONSTRAINT notice_check CHECK (num_nonnulls(department_id,offering_id,section_id,building) <= 1
    AND (author_role<>'admin' OR num_nonnulls(department_id,offering_id)=0)
    AND (author_role<>'principal' OR num_nonnulls(offering_id,building)=0)
    AND (author_role<>'hod' OR num_nonnulls(department_id,section_id)=1)
    AND (author_role<>'faculty' OR offering_id IS NOT NULL));
ALTER TABLE notice DROP CONSTRAINT notice_guardians_from_office,
  ADD CONSTRAINT notice_guardians_from_office CHECK (NOT for_guardians OR (author_role='admin' AND num_nonnulls(department_id,offering_id,section_id,building)=0));
CREATE INDEX notification_entity ON notification (institution_id,entity_id) WHERE kind='notice';

ALTER TABLE automation_rule DROP CONSTRAINT automation_rule_workflow_check,
  ADD CONSTRAINT automation_rule_workflow_check CHECK (workflow IN ('attendance','assignments','results','requests','timetable','cases','sports','partnerships','notices'));
INSERT INTO automation_rule (key,event_type,title,authority,workflow) VALUES
  ('notice-published-notify','notice.published','Tell everyone a published notice is addressed to, in the app and on phones that allow it','L3','notices');

ALTER TABLE push_message DROP CONSTRAINT push_message_kind_check,
  ADD CONSTRAINT push_message_kind_check CHECK (kind IN ('bus','transport','safety','notice'));

-- The worker resolves the audience: the notice itself, class mentors of a section, and bookings for building notices.
-- Read-only. It still reads no account or e-mail data (a class is its rosters and mentors; approval rosters admitted students).
GRANT SELECT ON notice, section_mentor, facility_booking TO nexus_worker;
