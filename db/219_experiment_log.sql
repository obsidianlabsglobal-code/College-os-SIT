-- CR-036: experiment documentation. Each experiment on an approved project keeps every revision of its method, materials,
-- observations and evidence; an edit adds a revision and never overwrites one. The supervising teacher can lock the current
-- revision, which closes the experiment to further edits. Scoped to team members, the supervisor and the department head.
CREATE TABLE research_experiment (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  current_revision integer NOT NULL DEFAULT 1 CHECK (current_revision > 0),
  locked_revision integer CHECK (locked_revision IS NULL OR locked_revision = current_revision),
  locked_by text REFERENCES "user",
  locked_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,project_id) REFERENCES research_project,
  CHECK (num_nonnulls(locked_revision,locked_by,locked_at) IN (0,3))
);
CREATE TABLE research_experiment_revision (
  institution_id uuid NOT NULL,
  experiment_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  method text NOT NULL CHECK (length(btrim(method)) BETWEEN 1 AND 4000),
  materials text NOT NULL CHECK (length(btrim(materials)) BETWEEN 1 AND 2000),
  observations text NOT NULL CHECK (length(btrim(observations)) BETWEEN 1 AND 4000),
  evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 1 AND 2000),
  change_note text CHECK (change_note IS NULL OR length(btrim(change_note)) BETWEEN 1 AND 500),
  author_id text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,experiment_id,revision),
  FOREIGN KEY (institution_id,experiment_id) REFERENCES research_experiment,
  CHECK ((revision = 1) = (change_note IS NULL))
);
GRANT SELECT, INSERT ON research_experiment, research_experiment_revision TO nexus_app;
GRANT UPDATE (current_revision,locked_revision,locked_by,locked_at) ON research_experiment TO nexus_app;
