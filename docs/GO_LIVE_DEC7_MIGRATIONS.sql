-- NEXUS go-live, 2026-12-07: migrations 920–996 from cc/int-wave4 in one all-or-nothing transaction.
-- Same effect as `npm run db:migrate`: each file runs in order and is recorded in schema_migration with the checksum the runner expects.
-- Run as the database owner (neondb_owner). If any statement fails, nothing is applied.
BEGIN;
SELECT pg_advisory_xact_lock(607146);
DO $guard$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migration WHERE name='910_staff_join_request.sql') THEN RAISE EXCEPTION 'Stop: 910_staff_join_request.sql is not applied, so this database is not the expected production schema.'; END IF;
  IF EXISTS (SELECT 1 FROM schema_migration WHERE name IN ('920_class_subjects.sql','930_attendance_insights.sql','940_timetable_grid.sql','950_notice_reach.sql','960_internal_marks.sql','970_see_eligibility.sql','971_fee_due_reminders.sql','977_staff_leave_cover.sql','986_proctor_diary.sql','988_parent_teacher_meeting.sql','990_anti_ragging.sql','991_lab_records.sql','992_course_file_signoff.sql','994_guide_first_steps.sql','996_parent_teacher_meeting_changes.sql')) THEN RAISE EXCEPTION 'Stop: some of these migrations are already applied. Use npm run db:migrate instead.'; END IF;
END $guard$;

-- ===== 920_class_subjects.sql =====
-- Real subjects per class (live pilot, batch A).
-- 1. Terms get a creation time, so "the newest term" follows the order terms were added instead of random UUID order.
--    Rows that already exist get the migration time; with one term per college today, ties are broken by id.
ALTER TABLE academic_term ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();

-- 2. A subject (course) may carry a short code such as "EE51". Optional; letters, digits, space, dot, slash and dash.
ALTER TABLE course ADD COLUMN code text CHECK (code IS NULL OR code ~ '^[A-Za-z0-9][A-Za-z0-9 ./-]{0,15}$');

-- 3. A class's subject (offering) can be retired: it stops getting new students and teachers and leaves the subject
--    lists and the attendance picker, while its rosters, classes, attendance and marks stay readable. Nothing is deleted.
ALTER TABLE offering ADD COLUMN retired_at timestamptz, ADD COLUMN retired_by text REFERENCES "user"(id),
  ADD CONSTRAINT offering_retired_by CHECK ((retired_at IS NULL) = (retired_by IS NULL));

-- 4. Assignment author: a draft is private to the teacher who wrote it until it is published. Older rows have no author
--    and stay shared with every teacher of the offering, as before.
ALTER TABLE assignment ADD COLUMN author_id text REFERENCES "user"(id);

-- 5. "Record attendance for a class you held" (lib/quick-attendance.ts) only clashes with the teacher's own classes.
--    Two teachers of one section may each record a class they held at the same time (different subjects, lab batches
--    or a combined class), so those after-the-fact records no longer take part in the section and room clash rules.
--    Scheduled timetable classes keep both rules unchanged.
ALTER TABLE class_session ADD COLUMN recorded_after boolean NOT NULL DEFAULT false;
UPDATE class_session c SET recorded_after = true WHERE EXISTS (SELECT 1 FROM audit_event a
  WHERE a.institution_id = c.institution_id AND a.entity_id = c.id AND a.action = 'class.recorded_after');
ALTER TABLE class_session DROP CONSTRAINT class_section_overlap,
  ADD CONSTRAINT class_section_overlap EXCLUDE USING gist (institution_id WITH =,section_id WITH =,section_span WITH &&,slot WITH &&)
    WHERE (state IN ('published','conducted') AND NOT recorded_after),
  DROP CONSTRAINT class_room_overlap,
  ADD CONSTRAINT class_room_overlap EXCLUDE USING gist (institution_id WITH =,room_id WITH =,slot WITH &&)
    WHERE (state IN ('published','conducted') AND NOT recorded_after);

GRANT UPDATE (code) ON course TO nexus_app;
GRANT UPDATE (retired_at,retired_by) ON offering TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('920_class_subjects.sql','10e9fbcc614f63497b542c93e47a4075ae8eec2b9ade82245349e84aef52e9c0');

-- ===== 930_attendance_insights.sql =====
-- Attendance insights: the college-wide attendance minimum, shared read views, shortage alert state and mentor digests.

-- The minimum every subject is measured against unless the office set a planning target for that offering
-- (attendance_planning_target, db/012). No row means the built-in 75%, the university norm. Revisioned like planning targets.
CREATE TABLE attendance_minimum (
  institution_id uuid NOT NULL REFERENCES institution,
  revision integer NOT NULL CHECK (revision > 0),
  percent integer NOT NULL CHECK (percent BETWEEN 1 AND 100),
  actor_id text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,revision)
);
GRANT SELECT, INSERT ON attendance_minimum TO nexus_app;

-- Each student's mark in each conducted class, from that class's latest attendance revision (corrections replace earlier marks).
CREATE VIEW attendance_latest_mark AS
  SELECT s.institution_id,s.offering_id,s.id AS session_id,lower(s.slot) AS held_at,m.student_id,m.status
  FROM class_session s JOIN class_attendance_mark m ON (m.institution_id,m.session_id)=(s.institution_id,s.id)
  WHERE s.state='conducted' AND m.revision=(SELECT max(v.revision) FROM class_attendance_revision v
    WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id));

-- Present and recorded classes per student and offering.
CREATE VIEW attendance_standing AS
  SELECT institution_id,offering_id,student_id,count(*) FILTER (WHERE status='present')::int AS present,count(*)::int AS recorded
  FROM attendance_latest_mark GROUP BY institution_id,offering_id,student_id;

-- The percentage each offering is measured against: its planning target, else the college minimum, else 75.
CREATE VIEW attendance_offering_target AS
  SELECT o.institution_id,o.id AS offering_id,coalesce(p.percent,mn.percent,75) AS target,(p.percent IS NULL) AS college_minimum
  FROM offering o
  LEFT JOIN LATERAL (SELECT percent FROM attendance_planning_target t WHERE (t.institution_id,t.offering_id)=(o.institution_id,o.id)
    ORDER BY revision DESC LIMIT 1) p ON true
  LEFT JOIN LATERAL (SELECT percent FROM attendance_minimum a WHERE a.institution_id=o.institution_id ORDER BY revision DESC LIMIT 1) mn ON true;
GRANT SELECT ON attendance_latest_mark, attendance_standing, attendance_offering_target TO nexus_app;

-- Whether a student was last told they are below in a subject. An alert is sent on the change to below only, so a student
-- hears once per fall; recovering clears it, and a later fall alerts again.
CREATE TABLE attendance_shortage_state (
  institution_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  below boolean NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,offering_id,student_id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering
);
-- One digest per mentor per college-local day.
CREATE TABLE attendance_mentor_digest (
  institution_id uuid NOT NULL REFERENCES institution,
  mentor_id text NOT NULL REFERENCES "user",
  day date NOT NULL,
  PRIMARY KEY (institution_id,mentor_id,day)
);

-- The worker's run. Like mail_limit_notify (db/820), a notification needs an audit event and the worker role never writes
-- audit_event directly, so this definer function does it: metadata only (offering or college, student or mentor id, 'system').
-- The actor is one of the college's current office accounts because the check is made by the system, not by a person.
-- Idempotent: a second run in the same state sends nothing.
CREATE FUNCTION public.attendance_shortage_scan() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  college record;
  hit record;
  event bigint;
  sent integer := 0;
BEGIN
  FOR college IN
    SELECT i.id,i.timezone,(SELECT m.account_id FROM membership m WHERE m.institution_id=i.id AND m.role='admin' AND m.ended_at IS NULL
                 ORDER BY m.account_id LIMIT 1) AS actor
    FROM institution i ORDER BY i.id
  LOOP
    CONTINUE WHEN college.actor IS NULL;
    PERFORM pg_advisory_xact_lock(hashtextextended('attendance-shortage:'||college.id::text,0));
    UPDATE attendance_shortage_state x SET below=false,changed_at=clock_timestamp()
      FROM attendance_standing s JOIN attendance_offering_target t USING (institution_id,offering_id)
      WHERE x.institution_id=college.id AND x.below AND (s.institution_id,s.offering_id,s.student_id)=(x.institution_id,x.offering_id,x.student_id)
        AND 100*s.present >= t.target*s.recorded;
    FOR hit IN
      SELECT s.offering_id,s.student_id,s.present,s.recorded,t.target,c.name AS course
      FROM attendance_standing s JOIN attendance_offering_target t USING (institution_id,offering_id)
      JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=(s.institution_id,s.offering_id,s.student_id) AND r.role='student' AND r.ended_at IS NULL
      JOIN membership m ON (m.institution_id,m.account_id)=(s.institution_id,s.student_id) AND m.role='student' AND m.ended_at IS NULL
      LEFT JOIN attendance_shortage_state x ON (x.institution_id,x.offering_id,x.student_id)=(s.institution_id,s.offering_id,s.student_id)
      WHERE s.institution_id=college.id AND 100*s.present < t.target*s.recorded AND x.below IS NOT TRUE
      ORDER BY s.offering_id,s.student_id
    LOOP
      INSERT INTO attendance_shortage_state (institution_id,offering_id,student_id,below) VALUES (college.id,hit.offering_id,hit.student_id,true)
        ON CONFLICT (institution_id,offering_id,student_id) DO UPDATE SET below=true,changed_at=clock_timestamp();
      INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id,ref)
        VALUES (college.id,college.actor,hit.offering_id,'attendance.shortage_alert',hit.student_id,'system') RETURNING id INTO event;
      INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
        VALUES (college.id,hit.student_id,event,'attendance_shortage',hit.offering_id,left(format('%s attendance is %s%%, below the %s%% minimum. %s',
          hit.course,round(100.0*hit.present/hit.recorded,1),hit.target,
          CASE WHEN hit.target=100 THEN 'Talk to your teacher or mentor about what you can do.'
            ELSE format('Attend the next %s classes to get back to %s%%.',ceil((hit.target*hit.recorded-100*hit.present)::numeric/(100-hit.target)),hit.target) END),300))
        ON CONFLICT DO NOTHING;
      sent := sent + 1;
    END LOOP;
    -- Mentor digest once a day, after classes (17:00 college time), only when at least one mentee is below somewhere.
    CONTINUE WHEN (clock_timestamp() AT TIME ZONE college.timezone)::time < time '17:00';
    FOR hit IN
      SELECT sm.account_id AS mentor,count(DISTINCT s.student_id)::int AS students,count(*)::int AS subjects
      FROM (SELECT DISTINCT institution_id,account_id,section_id FROM section_mentor WHERE institution_id=college.id AND ended_at IS NULL) sm
      JOIN membership fm ON (fm.institution_id,fm.account_id)=(sm.institution_id,sm.account_id) AND fm.role='faculty' AND fm.ended_at IS NULL
      JOIN offering o ON (o.institution_id,o.section_id)=(sm.institution_id,sm.section_id)
      JOIN attendance_standing s ON (s.institution_id,s.offering_id)=(o.institution_id,o.id)
      JOIN attendance_offering_target t ON (t.institution_id,t.offering_id)=(o.institution_id,o.id)
      JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=(s.institution_id,s.offering_id,s.student_id) AND r.role='student' AND r.ended_at IS NULL
      WHERE 100*s.present < t.target*s.recorded
      GROUP BY sm.account_id ORDER BY sm.account_id
    LOOP
      INSERT INTO attendance_mentor_digest (institution_id,mentor_id,day)
        VALUES (college.id,hit.mentor,(clock_timestamp() AT TIME ZONE college.timezone)::date) ON CONFLICT DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id,ref)
        VALUES (college.id,college.actor,college.id,'attendance.mentor_digest',hit.mentor,'system') RETURNING id INTO event;
      INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
        VALUES (college.id,hit.mentor,event,'attendance_digest',college.id,left(format('Attendance today: %s of your mentees %s below the minimum in %s %s.',
          hit.students,CASE WHEN hit.students=1 THEN 'is' ELSE 'are' END,hit.subjects,CASE WHEN hit.subjects=1 THEN 'subject' ELSE 'subjects' END),300))
        ON CONFLICT DO NOTHING;
      sent := sent + 1;
    END LOOP;
  END LOOP;
  RETURN sent;
END $$;

REVOKE ALL ON FUNCTION public.attendance_shortage_scan() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.attendance_shortage_scan() TO nexus_worker;

-- The two new notification kinds can be turned off like any other (keeps every kind db/579 allows).
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_kinds_check,
  ADD CONSTRAINT account_preference_muted_kinds_check CHECK (muted_kinds <@ ARRAY['assignment','reminder','result','class','correction','case',
    'attendance','request','followup','escalation','sport','partnership','meeting','attendance_shortage','attendance_digest']);

INSERT INTO worker_schedule (key,title,every) VALUES
  ('attendance-shortage','Tell students when a subject falls below the attendance minimum, and mentors once a day','1 hour');

INSERT INTO schema_migration (name,checksum) VALUES ('930_attendance_insights.sql','c393fd08459b127ede76340d8ad8c4af8c0e300669219fcac634defe454838d3');

-- ===== 940_timetable_grid.sql =====
-- Weekly timetable grid: the office and the HOD of a section's department fill a Mon–Sat × period grid per section.
-- One period plan per college (edited by the office or any HOD); class rows stay in class_session.
CREATE TABLE timetable_period_plan (
  institution_id uuid PRIMARY KEY REFERENCES institution,
  periods jsonb NOT NULL CHECK (jsonb_typeof(periods) = 'array' AND jsonb_array_length(periods) BETWEEN 1 AND 16),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by text NOT NULL REFERENCES "user",
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT, INSERT ON timetable_period_plan TO nexus_app;
GRANT UPDATE (periods, revision, updated_by, updated_at) ON timetable_period_plan TO nexus_app;

-- Editing a published grid slot changes its future occurrences in place (revision + change_reason, as room changes do);
-- past and recorded occurrences keep their original subject, teacher and room.
GRANT UPDATE (offering_id, faculty_id, batch_id, batch_number) ON class_session TO nexus_app;

-- A grid slot that was never published can be removed outright. Anything students could see is cancelled instead.
-- The guard applies to the app role only, so owner-run maintenance and test cleanup keep working.
CREATE FUNCTION class_session_delete_draft_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.state <> 'draft' AND current_user = 'nexus_app' THEN
    RAISE EXCEPTION 'Only draft classes can be deleted' USING ERRCODE = 'check_violation';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER class_session_delete_draft_only BEFORE DELETE ON class_session
  FOR EACH ROW EXECUTE FUNCTION class_session_delete_draft_only();
GRANT DELETE ON class_session TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('940_timetable_grid.sql','eca1f8de652eeb9a4b057ecaf3610f2ea9278c83edce79105a9a8af843bdc0b5');

-- ===== 950_notice_reach.sql =====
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

INSERT INTO schema_migration (name,checksum) VALUES ('950_notice_reach.sql','b2ca0ee1524e3bc0dab1f29977c61e4db09728f71e58afe87cd1772e45a6a947');

-- ===== 960_internal_marks.sql =====
-- SA-015 (marks): per-student continuous internal evaluation marks. A current teacher of an offering defines an assessment
-- (for example IA-1, out of 30, optional weight and date) and enters each rostered student's marks, or records them absent.
-- Marks are private to the course's teachers until the assessment is published. After publication a change is a new
-- revision with a reason; earlier revisions are kept as the correction trail. Revision 1 may be edited only while unpublished.
CREATE TABLE internal_assessment (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  max_marks smallint NOT NULL CHECK (max_marks BETWEEN 1 AND 200),
  weight smallint CHECK (weight BETWEEN 1 AND 100),
  held_on date,
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_by text REFERENCES "user",
  published_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  CHECK ((published_by IS NULL) = (published_at IS NULL))
);
CREATE UNIQUE INDEX internal_assessment_name ON internal_assessment (institution_id,offering_id,lower(btrim(name)));

CREATE TABLE internal_mark (
  institution_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  revision integer NOT NULL CHECK (revision > 0),
  marks numeric(4,1) CHECK (marks >= 0 AND marks * 2 = trunc(marks * 2)),
  absent boolean NOT NULL DEFAULT false,
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 300),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,assessment_id,student_id,revision),
  FOREIGN KEY (institution_id,assessment_id) REFERENCES internal_assessment,
  CHECK (absent = (marks IS NULL)),
  CHECK (revision = 1 OR reason IS NOT NULL)
);

GRANT SELECT, INSERT ON internal_assessment, internal_mark TO nexus_app;
GRANT UPDATE (published_by,published_at) ON internal_assessment TO nexus_app;
GRANT UPDATE (marks,absent,recorded_by,recorded_at) ON internal_mark TO nexus_app;
GRANT DELETE ON internal_assessment, internal_mark TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('960_internal_marks.sql','8ba6c664fc787d4ff6e3a3137c8daa6519527373d678197e4fdc8a665169eb89');

-- ===== 970_see_eligibility.sql =====
-- SA-016 / SA-007: eligibility for the semester-end examination (SEE) per course offering.
-- The rule values (CIE maximum and minimum share, attendance minimum, condonation band) are NOT confirmed university facts:
-- they are per-scheme, revisioned values the office or a department head sets, marked confirmed only with a source.
-- A department head reviews the computed list and freezes it once per offering; the snapshot below is what was frozen.
CREATE TABLE see_eligibility_rule (
  institution_id uuid NOT NULL,
  scheme_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  cie_max_marks smallint NOT NULL CHECK (cie_max_marks BETWEEN 1 AND 200),
  cie_min_percent smallint NOT NULL CHECK (cie_min_percent BETWEEN 0 AND 100),
  attendance_min_percent smallint NOT NULL CHECK (attendance_min_percent BETWEEN 1 AND 100),
  condonation_floor_percent smallint NOT NULL CHECK (condonation_floor_percent BETWEEN 0 AND 100),
  confirmed boolean NOT NULL DEFAULT false,
  source text CHECK (source IS NULL OR length(btrim(source)) BETWEEN 1 AND 300),
  set_by text NOT NULL REFERENCES "user",
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,scheme_id,revision),
  FOREIGN KEY (institution_id,scheme_id) REFERENCES academic_scheme,
  CHECK (condonation_floor_percent <= attendance_min_percent),
  CHECK (NOT confirmed OR source IS NOT NULL)
);

-- SA-007: attendance condonation. The student (or their mentor) asks per course with a reason while attendance is inside the
-- condonation band; the course's department head recommends or declines; the principal approves or declines a recommendation.
CREATE TABLE attendance_condonation (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  requested_by text NOT NULL REFERENCES "user",
  requester_role text NOT NULL CHECK (requester_role IN ('student','mentor')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  attendance_percent numeric(4,1) NOT NULL CHECK (attendance_percent BETWEEN 0 AND 100),
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','recommended','approved','declined')),
  hod_by text REFERENCES "user",
  hod_at timestamptz,
  hod_reason text CHECK (hod_reason IS NULL OR length(btrim(hod_reason)) BETWEEN 1 AND 500),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  CHECK ((hod_at IS NULL) = (hod_by IS NULL) AND (hod_at IS NULL) = (hod_reason IS NULL)),
  CHECK ((decided_at IS NULL) = (decided_by IS NULL) AND (decided_at IS NULL) = (decision_reason IS NULL)),
  CHECK (state <> 'requested' OR (hod_at IS NULL AND decided_at IS NULL)),
  CHECK (state <> 'recommended' OR (hod_at IS NOT NULL AND decided_at IS NULL)),
  CHECK (state <> 'approved' OR decided_at IS NOT NULL),
  CHECK (state <> 'declined' OR hod_at IS NOT NULL),
  CHECK (decided_at IS NULL OR hod_at IS NOT NULL)
);
CREATE UNIQUE INDEX attendance_condonation_open ON attendance_condonation (institution_id,offering_id,student_id) WHERE state <> 'declined';

CREATE TABLE see_eligibility_freeze (
  institution_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  scheme_id uuid NOT NULL,
  rule_revision integer NOT NULL,
  frozen_by text NOT NULL REFERENCES "user",
  frozen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,offering_id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  FOREIGN KEY (institution_id,scheme_id,rule_revision) REFERENCES see_eligibility_rule
);
CREATE TABLE see_eligibility_entry (
  institution_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  status text NOT NULL CHECK (status IN ('eligible','not_eligible')),
  condoned boolean NOT NULL DEFAULT false,
  cie_percent numeric(4,1) CHECK (cie_percent BETWEEN 0 AND 100),
  attendance_percent numeric(4,1) CHECK (attendance_percent BETWEEN 0 AND 100),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  PRIMARY KEY (institution_id,offering_id,student_id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES see_eligibility_freeze
);

GRANT SELECT, INSERT ON see_eligibility_rule, attendance_condonation, see_eligibility_freeze, see_eligibility_entry TO nexus_app;
GRANT UPDATE (state,hod_by,hod_at,hod_reason,decided_by,decided_at,decision_reason) ON attendance_condonation TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('970_see_eligibility.sql','299fa3d6d088f53987125ecd12f320302c7a8221c44b28bccabbf0c26a8f8faf');

-- ===== 971_fee_due_reminders.sql =====
-- AD-013: fee due reminders. For an approved fee that is not yet fully reconciled, the worker tells the student once a few
-- days before the due date and once on the due date, in the app and (where the member allows it) on their phone.
-- Status only: the title states the fee, the date and whether it is paid; it carries no payment link and NEXUS moves no money.

-- One row per fee and stage, so every run after the first in a window sends nothing.
CREATE TABLE fee_due_reminder (
  institution_id uuid NOT NULL,
  fee_record_id uuid NOT NULL,
  stage text NOT NULL CHECK (stage IN ('before','due')),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,fee_record_id,stage),
  FOREIGN KEY (institution_id,fee_record_id) REFERENCES fee_record
);
GRANT SELECT ON fee_due_reminder TO nexus_app;

-- The new kind can be muted like any other, in the app and on the phone.
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_kinds_check,
  ADD CONSTRAINT account_preference_muted_kinds_check CHECK (muted_kinds <@ ARRAY['assignment','reminder','result','class','correction','case',
    'attendance','request','followup','escalation','sport','partnership','meeting','attendance_shortage','attendance_digest','fee']);
ALTER TABLE account_preference DROP CONSTRAINT account_preference_muted_push_kinds_check,
  ADD CONSTRAINT account_preference_muted_push_kinds_check CHECK (muted_push_kinds <@ ARRAY['bus','transport','fee']);
ALTER TABLE push_message DROP CONSTRAINT push_message_kind_check,
  ADD CONSTRAINT push_message_kind_check CHECK (kind IN ('bus','transport','safety','notice','fee'));

-- The worker's run, like attendance_shortage_scan (db/930): a definer function writes the audit event (metadata only: the fee
-- record, the student, 'system') with one of the college's current office accounts as the actor, then the inbox item, then the
-- phone message. A member who muted fee reminders in the app gets neither; one who muted them only for phones gets the inbox
-- item and the push insert trigger records the phone message as muted.
-- shortcut: the "before" reminder window is a fixed 3 days for every college; make it an office setting if a college asks.
CREATE FUNCTION public.fee_due_reminder_scan() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  college record;
  hit record;
  event bigint;
  sent integer := 0;
BEGIN
  FOR college IN
    SELECT i.id,(clock_timestamp() AT TIME ZONE i.timezone)::date AS today,
      (SELECT m.account_id FROM membership m WHERE m.institution_id=i.id AND m.role='admin' AND m.ended_at IS NULL ORDER BY m.account_id LIMIT 1) AS actor
    FROM institution i ORDER BY i.id
  LOOP
    CONTINUE WHEN college.actor IS NULL;
    PERFORM pg_advisory_xact_lock(hashtextextended('fee-due-reminder:'||college.id::text,0));
    FOR hit IN
      SELECT f.id,f.student_id,f.label,f.amount_paise,f.due_on,v.stage,
        coalesce((SELECT sum(l.amount_paise) FROM fee_import_line l WHERE l.institution_id=f.institution_id
          AND ((l.result='matched' AND l.fee_record_id=f.id) OR (l.resolution='applied' AND l.applied_record_id=f.id))),0) AS reconciled
      FROM fee_record f
      CROSS JOIN LATERAL (SELECT CASE WHEN f.due_on=college.today THEN 'due' WHEN f.due_on-college.today BETWEEN 1 AND 3 THEN 'before' END AS stage) v
      JOIN membership m ON (m.institution_id,m.account_id)=(f.institution_id,f.student_id) AND m.role='student' AND m.ended_at IS NULL
      WHERE f.institution_id=college.id AND f.state='approved' AND v.stage IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM fee_due_reminder r WHERE (r.institution_id,r.fee_record_id,r.stage)=(f.institution_id,f.id,v.stage))
        AND NOT EXISTS (SELECT 1 FROM account_preference p WHERE (p.institution_id,p.account_id)=(f.institution_id,f.student_id) AND 'fee' = ANY(p.muted_kinds))
      ORDER BY f.due_on,f.id
    LOOP
      CONTINUE WHEN hit.reconciled >= hit.amount_paise;
      INSERT INTO fee_due_reminder (institution_id,fee_record_id,stage) VALUES (college.id,hit.id,hit.stage);
      INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id,ref)
        VALUES (college.id,college.actor,hit.id,'fee.due_reminder',hit.student_id,'system') RETURNING id INTO event;
      INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
        VALUES (college.id,hit.student_id,event,'fee',hit.id,left(format('%s is due %s (%s). Status: %s.',hit.label,
          CASE WHEN hit.stage='due' THEN 'today' ELSE 'in '||(hit.due_on-college.today)||CASE WHEN hit.due_on-college.today=1 THEN ' day' ELSE ' days' END END,
          to_char(hit.due_on,'DD Mon YYYY'),CASE WHEN hit.reconciled>0 THEN 'part paid' ELSE 'not paid yet' END),300))
        ON CONFLICT DO NOTHING;
      INSERT INTO push_message (institution_id,account_id,title,body,url,kind)
        VALUES (college.id,hit.student_id,left(CASE WHEN hit.stage='due' THEN 'Fee due today' ELSE 'Fee due soon' END,120),
          left(format('%s, due %s. Open NEXUS to see its status.',hit.label,to_char(hit.due_on,'DD Mon YYYY')),300),
          '/fees?institution='||college.id||'&role=student','fee');
      sent := sent + 1;
    END LOOP;
  END LOOP;
  RETURN sent;
END $$;
REVOKE ALL ON FUNCTION public.fee_due_reminder_scan() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fee_due_reminder_scan() TO nexus_worker;

INSERT INTO worker_schedule (key,title,every) VALUES
  ('fee-due-reminders','Remind students of an approved, unpaid fee three days before its due date and on the day','1 hour');

INSERT INTO schema_migration (name,checksum) VALUES ('971_fee_due_reminders.sql','9d2731a60f53a5f89873d8f0d4345169e22c3323383eeb012940df6a15e9c484');

-- ===== 977_staff_leave_cover.sql =====
-- Staff leave, class cover (substitution) and term end dates.

-- Term end: weekly classes are generated up to this date (inclusive) instead of a fixed 16 weeks. Set by the office or an HOD.
ALTER TABLE academic_term ADD COLUMN ends_on date;
GRANT UPDATE (ends_on) ON academic_term TO nexus_app;

-- The college's leave kinds and how many days of leave also need the principal. No row means the built-in defaults
-- (casual, on duty, earned, other; more than 3 days), which the college has not confirmed. Revisioned like the period plan.
CREATE TABLE staff_leave_policy (
  institution_id uuid PRIMARY KEY REFERENCES institution,
  kinds text[] NOT NULL CHECK (cardinality(kinds) BETWEEN 1 AND 12),
  principal_after_days numeric(4,1) NOT NULL CHECK (principal_after_days BETWEEN 0.5 AND 60),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by text NOT NULL REFERENCES "user",
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
GRANT SELECT, INSERT ON staff_leave_policy TO nexus_app;
GRANT UPDATE (kinds, principal_after_days, revision, updated_by, updated_at) ON staff_leave_policy TO nexus_app;

-- A teacher's leave request, or an absence the HOD records (requested_by is then the HOD and it starts approved).
-- The department is the teacher's at request time: the department owning most of the subjects they teach.
CREATE TABLE staff_leave (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  department_id uuid NOT NULL,
  kind text NOT NULL CHECK (length(btrim(kind)) BETWEEN 1 AND 40),
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  half_day boolean NOT NULL DEFAULT false,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  needs_principal boolean NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','with_principal','approved','declined')),
  requested_by text NOT NULL REFERENCES "user",
  hod_by text REFERENCES "user",
  hod_note text CHECK (hod_note IS NULL OR length(hod_note) <= 500),
  hod_at timestamptz,
  principal_by text REFERENCES "user",
  principal_note text CHECK (principal_note IS NULL OR length(principal_note) <= 500),
  principal_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK (ends_on >= starts_on AND ends_on - starts_on < 60),
  CHECK (NOT half_day OR starts_on = ends_on),
  CHECK (state = 'pending' OR hod_at IS NOT NULL),
  CHECK (state <> 'with_principal' OR needs_principal)
);
CREATE INDEX staff_leave_dates ON staff_leave (institution_id,department_id,starts_on,ends_on);
CREATE INDEX staff_leave_teacher ON staff_leave (institution_id,account_id,starts_on DESC);
GRANT SELECT, INSERT ON staff_leave TO nexus_app;
GRANT UPDATE (state, hod_by, hod_note, hod_at, principal_by, principal_note, principal_at) ON staff_leave TO nexus_app;

-- The HOD's choice of who takes one class during an approved leave or absence. One active cover per class; replacing a
-- substitute ends the earlier row. While active, the substitute sees the class and may record its attendance (lib/academic-day.ts).
CREATE TABLE class_substitution (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  leave_id uuid NOT NULL,
  substitute_id text NOT NULL REFERENCES "user",
  assigned_by text NOT NULL REFERENCES "user",
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  ended_by text REFERENCES "user",
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,session_id) REFERENCES class_session ON DELETE CASCADE,
  FOREIGN KEY (institution_id,leave_id) REFERENCES staff_leave,
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);
CREATE UNIQUE INDEX class_substitution_active ON class_substitution (institution_id,session_id) WHERE ended_at IS NULL;
CREATE INDEX class_substitution_teacher ON class_substitution (institution_id,substitute_id) WHERE ended_at IS NULL;
GRANT SELECT, INSERT ON class_substitution TO nexus_app;
GRANT UPDATE (ended_at, ended_by) ON class_substitution TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('977_staff_leave_cover.sql','009c09395ca569d55621915292c8601f0bba8d94529d745a3303108a9d790c7a');

-- ===== 986_proctor_diary.sql =====
-- Proctor diary (batch P). A mentor records dated meetings with each current mentee (mentor_assignment, db/021): the topic,
-- the action agreed, whether a parent was contacted and how, and a snapshot of the student's attendance and published
-- internal marks taken when the entry is saved, so later corrections do not rewrite what the mentor saw. No parent phone
-- numbers are stored. Once per semester the mentor writes a summary per mentee, which the department HOD can read.
CREATE TABLE proctor_meeting (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL,
  met_on date NOT NULL,
  topic text NOT NULL CHECK (length(btrim(topic)) BETWEEN 1 AND 300),
  agreed_action text NOT NULL CHECK (length(btrim(agreed_action)) BETWEEN 1 AND 1000),
  parent_contact text NOT NULL CHECK (parent_contact IN ('none','call','meeting','message')),
  attendance_present integer NOT NULL CHECK (attendance_present >= 0),
  attendance_recorded integer NOT NULL CHECK (attendance_recorded >= attendance_present),
  attendance_below integer NOT NULL CHECK (attendance_below >= 0),
  marks_courses integer NOT NULL CHECK (marks_courses >= 0),
  marks_low integer NOT NULL CHECK (marks_low BETWEEN 0 AND marks_courses),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,assignment_id) REFERENCES mentor_assignment
);
CREATE INDEX proctor_meeting_assignment ON proctor_meeting (institution_id,assignment_id,met_on);

CREATE TABLE proctor_summary (
  institution_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  semester smallint NOT NULL CHECK (semester BETWEEN 1 AND 10),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 2000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,assignment_id,semester),
  FOREIGN KEY (institution_id,assignment_id) REFERENCES mentor_assignment
);

GRANT SELECT, INSERT ON proctor_meeting, proctor_summary TO nexus_app;
GRANT UPDATE (summary,revision,recorded_by,recorded_at) ON proctor_summary TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('986_proctor_diary.sql','60270df5ab1e447a1d69ec849a868a9611091bfb36d2acd4c4a8ca1759bfd794');

-- ===== 988_parent_teacher_meeting.sql =====
-- Department-run parent–teacher meetings (batch P). The section's class mentor (section_mentor, db/070) or the HOD of a
-- department teaching the section schedules a meeting for the section; afterwards they record, per student, attended /
-- not attended / rescheduled with an optional note. Students on the section's rolls see upcoming meetings on Today.
-- Separate from guardian_meeting (guardian-requested, db/840): no guardian account is needed.
CREATE TABLE parent_teacher_meeting (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  place text NOT NULL CHECK (length(btrim(place)) BETWEEN 1 AND 160),
  agenda text NOT NULL CHECK (length(btrim(agenda)) BETWEEN 1 AND 1000),
  scheduled_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,section_id) REFERENCES section
);
CREATE INDEX parent_teacher_meeting_section ON parent_teacher_meeting (institution_id,section_id,starts_at);

CREATE TABLE parent_teacher_outcome (
  institution_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  status text NOT NULL CHECK (status IN ('attended','not_attended','rescheduled')),
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,meeting_id,student_id),
  FOREIGN KEY (institution_id,meeting_id) REFERENCES parent_teacher_meeting
);

GRANT SELECT, INSERT ON parent_teacher_meeting, parent_teacher_outcome TO nexus_app;
GRANT UPDATE (status,note,revision,recorded_by,recorded_at) ON parent_teacher_outcome TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('988_parent_teacher_meeting.sql','8bbc6c5c95aacf9cbca47ac7687ee044a3bde81c35090da25e94163eb6c1897c');

-- ===== 990_anti_ragging.sql =====
-- Anti-ragging (batch P). The office or the principal names an anti-ragging committee from current staff. Any current
-- member may report ragging, by name or anonymously; the committee reads reports, adds notes and closes them with an outcome.
--
-- Reporter identity is sealed: ragging_reporter holds who filed each report and the app role may only INSERT into it, never
-- read it. Two definer functions are the only ways back: a reporter lists their own reports, and a current principal reveals
-- an anonymous reporter with a recorded reason (an audit event is written in the same statement). Committee queries cannot
-- join it. A named report also carries the reporter on ragging_report.named_reporter_id, which the committee can read.
CREATE TABLE ragging_committee_member (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  added_by text NOT NULL REFERENCES "user",
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_by text REFERENCES "user",
  ended_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((ended_by IS NULL) = (ended_at IS NULL))
);
CREATE UNIQUE INDEX ragging_committee_current ON ragging_committee_member (institution_id,account_id) WHERE ended_at IS NULL;

CREATE TABLE ragging_report (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  anonymous boolean NOT NULL,
  named_reporter_id text REFERENCES "user",
  what_happened text NOT NULL CHECK (length(btrim(what_happened)) BETWEEN 1 AND 4000),
  where_when text CHECK (where_when IS NULL OR length(btrim(where_when)) BETWEEN 1 AND 300),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','in_review','closed')),
  outcome text CHECK (outcome IS NULL OR length(btrim(outcome)) BETWEEN 1 AND 1000),
  closed_by text REFERENCES "user",
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  CHECK (anonymous = (named_reporter_id IS NULL)),
  CHECK ((state = 'closed') = (outcome IS NOT NULL AND closed_by IS NOT NULL AND closed_at IS NOT NULL))
);
CREATE INDEX ragging_report_queue ON ragging_report (institution_id,state,created_at);

CREATE TABLE ragging_reporter (
  institution_id uuid NOT NULL,
  report_id uuid NOT NULL,
  reporter_id text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,report_id),
  FOREIGN KEY (institution_id,report_id) REFERENCES ragging_report
);
CREATE INDEX ragging_reporter_account ON ragging_reporter (institution_id,reporter_id);

CREATE TABLE ragging_note (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL,
  author_id text NOT NULL REFERENCES "user",
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,report_id) REFERENCES ragging_report
);

-- Each reveal of an anonymous reporter: who revealed it, when and why. The identity itself is not copied here.
CREATE TABLE ragging_reveal (
  institution_id uuid NOT NULL,
  report_id uuid NOT NULL,
  revealed_by text NOT NULL REFERENCES "user",
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 1000),
  revealed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,report_id,revealed_at),
  FOREIGN KEY (institution_id,report_id) REFERENCES ragging_report
);

-- Per-student anti-ragging undertaking: a status the office records (no document is uploaded). No row means not submitted.
CREATE TABLE ragging_undertaking (
  institution_id uuid NOT NULL REFERENCES institution,
  student_id text NOT NULL REFERENCES "user",
  submitted_on date,
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,student_id)
);

-- A reporter's own reports. The caller passes the signed-in account; it returns report ids only.
CREATE FUNCTION public.ragging_own_reports(p_institution uuid, p_account text) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.report_id FROM ragging_reporter r
  WHERE r.institution_id=p_institution AND r.reporter_id=p_account
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p_institution AND m.account_id=p_account AND m.ended_at IS NULL)
$$;

-- A current principal reveals who filed an anonymous report. Returns the reporter's account id, or NULL when the caller is
-- not a current principal or the report is not an anonymous report of this college. Records the reveal and its audit event.
CREATE FUNCTION public.ragging_reveal_reporter(p_institution uuid, p_report uuid, p_principal text, p_reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE reporter text;
BEGIN
  PERFORM 1 FROM membership WHERE institution_id=p_institution AND account_id=p_principal AND role='principal' AND ended_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT r.reporter_id INTO reporter FROM ragging_report k JOIN ragging_reporter r ON (r.institution_id,r.report_id)=(k.institution_id,k.id)
    WHERE k.institution_id=p_institution AND k.id=p_report AND k.anonymous;
  IF reporter IS NULL THEN RETURN NULL; END IF;
  INSERT INTO ragging_reveal (institution_id,report_id,revealed_by,reason) VALUES (p_institution,p_report,p_principal,btrim(p_reason));
  INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES (p_institution,p_principal,p_report,'ragging.identity_revealed');
  RETURN reporter;
END $$;

-- Reporters a current principal has already revealed, for that principal's view.
CREATE FUNCTION public.ragging_revealed_reporters(p_institution uuid, p_principal text) RETURNS TABLE (report_id uuid, reporter_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT DISTINCT r.report_id,r.reporter_id FROM ragging_reporter r
  JOIN ragging_reveal v ON (v.institution_id,v.report_id)=(r.institution_id,r.report_id)
  WHERE r.institution_id=p_institution
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p_institution AND m.account_id=p_principal AND m.role='principal' AND m.ended_at IS NULL)
$$;

REVOKE ALL ON ragging_reporter FROM PUBLIC;
GRANT INSERT ON ragging_reporter TO nexus_app;
GRANT SELECT, INSERT ON ragging_committee_member, ragging_report, ragging_note, ragging_reveal, ragging_undertaking TO nexus_app;
GRANT UPDATE (ended_by,ended_at) ON ragging_committee_member TO nexus_app;
GRANT UPDATE (state,outcome,closed_by,closed_at) ON ragging_report TO nexus_app;
GRANT UPDATE (submitted_on,recorded_by,recorded_at) ON ragging_undertaking TO nexus_app;
REVOKE ALL ON FUNCTION public.ragging_own_reports(uuid,text), public.ragging_reveal_reporter(uuid,uuid,text,text),
  public.ragging_revealed_reporters(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ragging_own_reports(uuid,text), public.ragging_reveal_reporter(uuid,uuid,text,text),
  public.ragging_revealed_reporters(uuid,text) TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('990_anti_ragging.sql','169eb205a783888d98e4dac2c0909b4f6e046792cbe2b60532b3fb4c92daf8e6');

-- ===== 991_lab_records.sql =====
-- Batch Q: lab records. Per lab offering the teacher keeps a numbered list of experiments; each week, per lab batch, they mark
-- each student on an experiment for conduct, record and viva (halves allowed) or AB for absent. Maximum marks per part are
-- set per offering (lab_record_scheme); without a row the app uses an unconfirmed default the college has not yet confirmed.
CREATE TABLE lab_record_scheme (
  institution_id uuid NOT NULL,
  offering_id uuid NOT NULL,
  conduct_max smallint NOT NULL CHECK (conduct_max BETWEEN 1 AND 100),
  record_max smallint NOT NULL CHECK (record_max BETWEEN 1 AND 100),
  viva_max smallint NOT NULL CHECK (viva_max BETWEEN 1 AND 100),
  updated_by text NOT NULL REFERENCES "user",
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,offering_id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering
);
CREATE TABLE lab_experiment (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  number smallint NOT NULL CHECK (number BETWEEN 1 AND 60),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,offering_id,number),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering
);
CREATE TABLE lab_experiment_mark (
  institution_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  absent boolean NOT NULL DEFAULT false,
  conduct numeric(4,1) CHECK (conduct >= 0 AND conduct * 2 = trunc(conduct * 2)),
  record numeric(4,1) CHECK (record >= 0 AND record * 2 = trunc(record * 2)),
  viva numeric(4,1) CHECK (viva >= 0 AND viva * 2 = trunc(viva * 2)),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,experiment_id,student_id),
  FOREIGN KEY (institution_id,experiment_id) REFERENCES lab_experiment,
  CHECK (NOT absent OR (conduct IS NULL AND record IS NULL AND viva IS NULL)),
  CHECK (absent OR conduct IS NOT NULL OR record IS NOT NULL OR viva IS NOT NULL)
);
CREATE INDEX lab_experiment_mark_student ON lab_experiment_mark (institution_id,student_id);

GRANT SELECT, INSERT ON lab_record_scheme, lab_experiment, lab_experiment_mark TO nexus_app;
GRANT UPDATE (conduct_max,record_max,viva_max,updated_by,updated_at) ON lab_record_scheme TO nexus_app;
GRANT UPDATE (title) ON lab_experiment TO nexus_app;
GRANT UPDATE (absent,conduct,record,viva,recorded_by,recorded_at), DELETE ON lab_experiment_mark TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('991_lab_records.sql','7c8d11a6fc072aa81bedc2b8a21498acd2e2cf55c9bde332893ba5c7446a9198');

-- ===== 992_course_file_signoff.sql =====
-- Batch Q: the department head's sign-off on an offering's course file. Each sign-off is a dated note kept as history
-- (never edited); the latest one is shown on the printable course file.
CREATE TABLE course_file_signoff (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 1000),
  signed_by text NOT NULL REFERENCES "user",
  signed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering
);
CREATE INDEX course_file_signoff_offering ON course_file_signoff (institution_id,offering_id,signed_at DESC);
GRANT SELECT, INSERT ON course_file_signoff TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('992_course_file_signoff.sql','58ae13185261bbfae796e65956f71182e2828f2cf3421f09aee1a2f86d74d906');

-- ===== 994_guide_first_steps.sql =====
-- ID-019: the "Start here" card on a staff member's Today, hidden for good per member, institution and role.
-- Replaces reading the guide.first_steps_hidden audit events as the record; the audit event is still written.
CREATE TABLE guide_first_steps (
  institution_id uuid NOT NULL REFERENCES institution,
  account_id text NOT NULL REFERENCES "user",
  role text NOT NULL CHECK (role IN ('student','faculty','hod','admin','principal','transport','driver')),
  hidden_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,account_id,role)
);
GRANT SELECT, INSERT ON guide_first_steps TO nexus_app;

-- Carry over choices already made: one row per member and role that hid the card before this table existed.
INSERT INTO guide_first_steps (institution_id,account_id,role,hidden_at)
SELECT m.institution_id, m.account_id, m.role, min(a.occurred_at)
FROM membership m JOIN audit_event a ON a.institution_id=m.institution_id AND a.entity_id=m.id
  AND a.action='guide.first_steps_hidden' AND a.actor_id=m.account_id
WHERE m.role IN ('student','faculty','hod','admin','principal','transport','driver')
GROUP BY m.institution_id, m.account_id, m.role
ON CONFLICT DO NOTHING;

INSERT INTO schema_migration (name,checksum) VALUES ('994_guide_first_steps.sql','a2443a81542aa4dbb2a980a5102ec9704ab998643555199592ff7b3fecc97d10');

-- ===== 996_parent_teacher_meeting_changes.sql =====
-- Parent–teacher meetings (db/988) can be changed or cancelled before they start, by the people who can schedule them.
-- changed_at marks a moved or edited meeting so students see "Time changed"; a cancelled meeting keeps its row with a reason.
ALTER TABLE parent_teacher_meeting
  ADD COLUMN changed_at timestamptz,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by text REFERENCES "user",
  ADD COLUMN cancel_reason text CHECK (cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 1 AND 500),
  ADD CONSTRAINT parent_teacher_meeting_cancelled CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL) AND (cancelled_at IS NULL) = (cancel_reason IS NULL));
GRANT UPDATE (starts_at,place,agenda,changed_at,cancelled_at,cancelled_by,cancel_reason) ON parent_teacher_meeting TO nexus_app;

INSERT INTO schema_migration (name,checksum) VALUES ('996_parent_teacher_meeting_changes.sql','9172c500c642ff0f43155fb018a76d9c060bddb4ba867bf106f80a26a7cc60c6');

COMMIT;

-- Check afterwards (should list 15 rows):
-- SELECT name, applied_at FROM schema_migration WHERE name >= '920' ORDER BY name;
