-- DH-016: the department head nominates teachers for a training activity. A nomination is a development plan on the
-- teacher's behalf (nominated_by set); the teacher records it done through the usual verified record, or drops it.
ALTER TABLE development_plan ADD COLUMN nominated_by text REFERENCES "user";
