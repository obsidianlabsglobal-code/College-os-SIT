-- A person can take back what they sent while nobody has acted on it (lib/staff-leave.ts, lib/connected.ts, lib/cases.ts). The record stays,
-- with the time it was taken back. The older build knows no such state, so each keeps one it does know: leave and requests read as declined
-- there, and a withdrawn notice as unpublished, which hides it from every reader and stops its alerts.

-- Leave: taken back before the department head decided, so there is no decision time.
ALTER TABLE staff_leave ADD COLUMN withdrawn_at timestamptz;
ALTER TABLE staff_leave DROP CONSTRAINT staff_leave_check2,
  ADD CONSTRAINT staff_leave_check2 CHECK (state='pending' OR hod_at IS NOT NULL OR withdrawn_at IS NOT NULL),
  ADD CONSTRAINT staff_leave_withdrawn CHECK (withdrawn_at IS NULL OR (state='declined' AND hod_at IS NULL));
GRANT UPDATE (withdrawn_at) ON staff_leave TO nexus_app;

-- A letter to the office: taken back before it had an owner.
ALTER TABLE case_record ADD COLUMN withdrawn_at timestamptz;
ALTER TABLE case_record DROP CONSTRAINT case_record_check3,
  ADD CONSTRAINT case_record_check3 CHECK (state='open' OR assigned_to IS NOT NULL OR withdrawn_at IS NOT NULL),
  ADD CONSTRAINT case_record_withdrawn CHECK (withdrawn_at IS NULL OR (state='declined' AND assigned_to IS NULL));
GRANT UPDATE (withdrawn_at) ON case_record TO nexus_app;

-- A service request: closed by the student who sent it.
ALTER TABLE service_request ADD COLUMN withdrawn_at timestamptz,
  ADD CONSTRAINT service_request_withdrawn CHECK (withdrawn_at IS NULL OR (status='declined' AND handled_by=student_id));
GRANT UPDATE (withdrawn_at) ON service_request TO nexus_app;

-- A notice: first_posted_at keeps when people could first read it.
ALTER TABLE notice ADD COLUMN withdrawn_at timestamptz, ADD COLUMN first_posted_at timestamptz,
  ADD CONSTRAINT notice_withdrawn CHECK (withdrawn_at IS NULL OR (published_at IS NULL AND first_posted_at IS NOT NULL));
GRANT UPDATE (withdrawn_at,first_posted_at) ON notice TO nexus_app;
