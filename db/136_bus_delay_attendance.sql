-- FC-030: preserve presence separately from a teacher's observed late arrival.
ALTER TABLE class_attendance_mark ADD COLUMN observed_late boolean NOT NULL DEFAULT false,
  ADD COLUMN teacher_counts_late boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT attendance_lateness_requires_presence CHECK (
    (NOT observed_late OR status='present') AND (NOT teacher_counts_late OR observed_late));
ALTER TABLE transport_disruption_notice
  ADD COLUMN delay_minutes integer CHECK (delay_minutes BETWEEN 1 AND 240),
  ADD COLUMN delayed_eta timestamptz,
  ADD CONSTRAINT disruption_delay_evidence CHECK ((delay_minutes IS NULL)=(delayed_eta IS NULL));

CREATE TABLE class_bus_delay_excuse (
  institution_id uuid NOT NULL,
  session_id uuid NOT NULL,
  student_id text NOT NULL,
  incident_id uuid NOT NULL,
  trip_id uuid NOT NULL,
  notice_sequence integer NOT NULL,
  service_on date NOT NULL,
  original_revision integer NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,session_id,student_id,incident_id),
  FOREIGN KEY (institution_id,session_id,original_revision,student_id) REFERENCES class_attendance_mark,
  FOREIGN KEY (institution_id,incident_id,notice_sequence,student_id) REFERENCES transport_disruption_receipt,
  FOREIGN KEY (institution_id,trip_id,student_id) REFERENCES transport_boarding
);
GRANT SELECT,INSERT ON class_bus_delay_excuse TO nexus_app;
