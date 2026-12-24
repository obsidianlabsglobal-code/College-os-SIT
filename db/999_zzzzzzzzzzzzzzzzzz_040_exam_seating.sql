-- Exam seating (AD-029, AD-009, SA-015, SA-016): one plan for one time slot, joining one or more published sittings, using one or
-- more rooms. New tables only, so the previous build keeps working on this schema.
-- Each child row carries its plan's time and a `live` flag through a cascading foreign key to the plan. `live` is computed from
-- the plan's state, so the application can never set it, and the constraints below hold in the database: no room, invigilator
-- or student in two published plans at overlapping times, and no sitting in two published plans.
CREATE TABLE exam_seating_plan (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  slot tstzrange NOT NULL CHECK (NOT isempty(slot) AND NOT lower_inf(slot) AND NOT upper_inf(slot)),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','published','withdrawn')),
  live boolean NOT NULL GENERATED ALWAYS AS (state = 'published') STORED,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  replaces_id uuid,
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The last person to change the draft. Somebody else publishes it, or a note records why nobody else could.
  prepared_by text NOT NULL REFERENCES "user",
  published_by text REFERENCES "user",
  published_at timestamptz,
  approval_note text CHECK (approval_note IS NULL OR length(btrim(approval_note)) BETWEEN 1 AND 500),
  withdrawn_by text REFERENCES "user",
  withdrawn_at timestamptz,
  withdraw_reason text CHECK (withdraw_reason IS NULL OR length(btrim(withdraw_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,id,slot,live),
  FOREIGN KEY (institution_id,replaces_id) REFERENCES exam_seating_plan,
  CONSTRAINT exam_seating_published CHECK ((published_by IS NULL) = (published_at IS NULL) AND (state <> 'published' OR published_by IS NOT NULL)
    AND (state <> 'draft' OR published_by IS NULL)),
  CONSTRAINT exam_seating_second_person CHECK (published_by IS NULL OR published_by <> prepared_by OR approval_note IS NOT NULL),
  CONSTRAINT exam_seating_withdrawn CHECK ((state = 'withdrawn') = (withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL AND withdraw_reason IS NOT NULL))
);
CREATE INDEX exam_seating_plan_window ON exam_seating_plan (institution_id,lower(slot));
CREATE UNIQUE INDEX exam_seating_one_replacement ON exam_seating_plan (institution_id,replaces_id) WHERE state = 'draft';

CREATE TABLE exam_seating_sitting (
  institution_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  sitting_id uuid NOT NULL,
  sitting_revision integer NOT NULL,
  slot tstzrange NOT NULL,
  live boolean NOT NULL DEFAULT false,
  PRIMARY KEY (institution_id,plan_id,sitting_id),
  FOREIGN KEY (institution_id,plan_id,slot,live) REFERENCES exam_seating_plan (institution_id,id,slot,live) ON UPDATE CASCADE,
  FOREIGN KEY (institution_id,sitting_id) REFERENCES exam_sitting
);
CREATE UNIQUE INDEX exam_seating_sitting_live ON exam_seating_sitting (institution_id,sitting_id) WHERE live;
CREATE INDEX exam_seating_sitting_plans ON exam_seating_sitting (institution_id,sitting_id);

-- Seats are numbered row by row from the front: seat s of row r is (r-1)*seats_per_row+s in `unusable` and `easy`.
CREATE TABLE exam_seating_room (
  institution_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  room_id uuid NOT NULL,
  rows_count integer NOT NULL CHECK (rows_count BETWEEN 1 AND 40),
  seats_per_row integer NOT NULL CHECK (seats_per_row BETWEEN 1 AND 40),
  unusable integer[] NOT NULL DEFAULT '{}',
  easy integer[] NOT NULL DEFAULT '{}',
  -- The room's recorded capacity when it was added; checked again against the room's record at publication.
  capacity integer CHECK (capacity > 0),
  slot tstzrange NOT NULL,
  live boolean NOT NULL DEFAULT false,
  PRIMARY KEY (institution_id,plan_id,room_id),
  FOREIGN KEY (institution_id,plan_id,slot,live) REFERENCES exam_seating_plan (institution_id,id,slot,live) ON UPDATE CASCADE,
  FOREIGN KEY (institution_id,room_id) REFERENCES campus_resource,
  CONSTRAINT exam_seating_room_seats CHECK (1 <= ALL (unusable) AND rows_count*seats_per_row >= ALL (unusable)
    AND 1 <= ALL (easy) AND rows_count*seats_per_row >= ALL (easy) AND NOT unusable && easy),
  CONSTRAINT exam_seating_room_capacity CHECK (capacity IS NULL OR rows_count*seats_per_row-cardinality(unusable) <= capacity),
  CONSTRAINT exam_seating_room_overlap EXCLUDE USING gist (institution_id WITH =,room_id WITH =,slot WITH &&) WHERE (live)
);

CREATE TABLE exam_seating_invigilator (
  institution_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  account_id text NOT NULL REFERENCES "user",
  room_id uuid NOT NULL,
  slot tstzrange NOT NULL,
  live boolean NOT NULL DEFAULT false,
  PRIMARY KEY (institution_id,plan_id,account_id),
  FOREIGN KEY (institution_id,plan_id,slot,live) REFERENCES exam_seating_plan (institution_id,id,slot,live) ON UPDATE CASCADE,
  FOREIGN KEY (institution_id,plan_id,room_id) REFERENCES exam_seating_room ON DELETE CASCADE,
  CONSTRAINT exam_seating_invigilator_overlap EXCLUDE USING gist (institution_id WITH =,account_id WITH =,slot WITH &&) WHERE (live)
);
CREATE INDEX exam_seating_invigilator_account ON exam_seating_invigilator (institution_id,account_id);

CREATE TABLE exam_seat (
  institution_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  sitting_id uuid NOT NULL,
  room_id uuid NOT NULL,
  row_no integer NOT NULL CHECK (row_no >= 1),
  seat_no integer NOT NULL CHECK (seat_no >= 1),
  -- Placed by hand: kept when the seating is made again.
  fixed boolean NOT NULL DEFAULT false,
  slot tstzrange NOT NULL,
  live boolean NOT NULL DEFAULT false,
  PRIMARY KEY (institution_id,plan_id,student_id),
  CONSTRAINT exam_seat_once UNIQUE (institution_id,plan_id,room_id,row_no,seat_no) DEFERRABLE INITIALLY IMMEDIATE,
  FOREIGN KEY (institution_id,plan_id,slot,live) REFERENCES exam_seating_plan (institution_id,id,slot,live) ON UPDATE CASCADE,
  FOREIGN KEY (institution_id,plan_id,sitting_id) REFERENCES exam_seating_sitting,
  FOREIGN KEY (institution_id,plan_id,room_id) REFERENCES exam_seating_room,
  CONSTRAINT exam_seat_student_overlap EXCLUDE USING gist (institution_id WITH =,student_id WITH =,slot WITH &&) WHERE (live)
);
CREATE INDEX exam_seat_student ON exam_seat (institution_id,student_id);

-- A seat must exist in its room and be usable, whichever of the two rows is written.
CREATE FUNCTION public.exam_seat_usable() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM exam_seating_room r WHERE (r.institution_id,r.plan_id,r.room_id)=(NEW.institution_id,NEW.plan_id,NEW.room_id)
      AND NEW.row_no <= r.rows_count AND NEW.seat_no <= r.seats_per_row AND NOT ((NEW.row_no-1)*r.seats_per_row+NEW.seat_no = ANY(r.unusable))) THEN
    RAISE EXCEPTION 'exam seat is not usable' USING ERRCODE = '23514', CONSTRAINT = 'exam_seat_usable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER exam_seat_usable BEFORE INSERT OR UPDATE OF room_id,row_no,seat_no ON exam_seat FOR EACH ROW EXECUTE FUNCTION public.exam_seat_usable();
CREATE FUNCTION public.exam_room_keeps_seats() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM exam_seat s WHERE (s.institution_id,s.plan_id,s.room_id)=(NEW.institution_id,NEW.plan_id,NEW.room_id)
      AND (s.row_no > NEW.rows_count OR s.seat_no > NEW.seats_per_row OR (s.row_no-1)*NEW.seats_per_row+s.seat_no = ANY(NEW.unusable))) THEN
    RAISE EXCEPTION 'a student sits in a seat this change removes' USING ERRCODE = '23514', CONSTRAINT = 'exam_seat_usable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER exam_room_keeps_seats BEFORE UPDATE OF rows_count,seats_per_row,unusable ON exam_seating_room FOR EACH ROW EXECUTE FUNCTION public.exam_room_keeps_seats();

-- Only the mark that a student needs an easy-to-reach seat: no reason and no health detail. Read by the exam cell alone;
-- taking the mark away deletes the row.
CREATE TABLE exam_easy_seat (
  institution_id uuid NOT NULL REFERENCES institution,
  student_id text NOT NULL REFERENCES "user",
  marked_by text NOT NULL REFERENCES "user",
  marked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,student_id)
);

-- On the day: who was absent, and short incident notes. Added to, never changed or deleted. A correction is a new row.
CREATE TABLE exam_room_record (
  institution_id uuid NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  plan_id uuid NOT NULL,
  room_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('absent','present','incident')),
  student_id text REFERENCES "user",
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 300),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,plan_id,room_id) REFERENCES exam_seating_room,
  CONSTRAINT exam_room_record_shape CHECK ((kind = 'incident') = (note IS NOT NULL) AND (kind = 'incident') = (student_id IS NULL))
);
CREATE INDEX exam_room_record_room ON exam_room_record (institution_id,plan_id,room_id,id);

GRANT SELECT, INSERT ON exam_seating_plan, exam_seating_sitting, exam_seating_room, exam_seating_invigilator, exam_seat, exam_easy_seat, exam_room_record TO nexus_app;
GRANT UPDATE (state,revision,prepared_by,published_by,published_at,approval_note,withdrawn_by,withdrawn_at,withdraw_reason) ON exam_seating_plan TO nexus_app;
GRANT UPDATE (sitting_revision) ON exam_seating_sitting TO nexus_app;
GRANT UPDATE (rows_count,seats_per_row,unusable,easy,capacity) ON exam_seating_room TO nexus_app;
GRANT UPDATE (room_id,row_no,seat_no,fixed) ON exam_seat TO nexus_app;
GRANT DELETE ON exam_seating_sitting, exam_seating_room, exam_seating_invigilator, exam_seat, exam_easy_seat TO nexus_app;
