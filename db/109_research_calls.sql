-- FC-021: research opportunities (funding calls, conferences, collaborations) a department head posts for teachers
-- in the department, and the teachers' own notes that they plan to apply, optionally naming one of their projects.
CREATE TABLE research_call (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('funding','conference','collaboration','other')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  sponsor text NOT NULL CHECK (length(btrim(sponsor)) BETWEEN 1 AND 160),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 1200),
  deadline date NOT NULL,
  posted_by text NOT NULL REFERENCES "user",
  posted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department
);
CREATE INDEX research_call_open ON research_call (institution_id,department_id,deadline) WHERE withdrawn_at IS NULL;
CREATE TABLE research_call_interest (
  institution_id uuid NOT NULL,
  call_id uuid NOT NULL,
  faculty_id text NOT NULL REFERENCES "user",
  project_id uuid,
  noted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,call_id,faculty_id),
  FOREIGN KEY (institution_id,call_id) REFERENCES research_call ON DELETE CASCADE, -- cleanup only; nexus_app cannot delete calls
  FOREIGN KEY (institution_id,project_id) REFERENCES research_project
);
GRANT SELECT, INSERT ON research_call, research_call_interest TO nexus_app;
GRANT UPDATE (withdrawn_at) ON research_call TO nexus_app;
GRANT UPDATE (project_id,noted_at), DELETE ON research_call_interest TO nexus_app;
