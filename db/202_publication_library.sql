-- FC-022: department publication library. Faculty and department heads record publications they can point to,
-- with provenance (who added it, where it came from, when). Search runs over this table only: no external index or
-- database is queried. Citations are produced from these fields deterministically (IEEE and APA).
CREATE TABLE publication (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('article','conference','book','chapter','report')),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  authors jsonb NOT NULL CHECK (jsonb_typeof(authors) = 'array' AND jsonb_array_length(authors) BETWEEN 1 AND 30),
  author_text text NOT NULL CHECK (length(author_text) BETWEEN 1 AND 3000),
  year smallint NOT NULL CHECK (year BETWEEN 1900 AND 2100),
  venue text NOT NULL CHECK (length(btrim(venue)) BETWEEN 1 AND 300),
  volume text CHECK (volume IS NULL OR length(btrim(volume)) BETWEEN 1 AND 20),
  issue text CHECK (issue IS NULL OR length(btrim(issue)) BETWEEN 1 AND 20),
  pages text CHECK (pages IS NULL OR pages ~ '^[0-9A-Za-z]{1,8}((-|–)[0-9A-Za-z]{1,8})?$'),
  doi text CHECK (doi IS NULL OR (doi ~ '^10\.[0-9]{4,9}/\S+$' AND length(doi) <= 200)),
  url text CHECK (url IS NULL OR (url ~ '^https://' AND length(url) <= 500)),
  access text NOT NULL CHECK (access IN ('open','library','author')),
  sharing text NOT NULL CHECK (sharing IN ('department','institution')),
  source text NOT NULL CHECK (source IN ('publisher','repository','author','library','department')),
  source_note text CHECK (source_note IS NULL OR length(btrim(source_note)) BETWEEN 1 AND 300),
  added_by text NOT NULL REFERENCES "user",
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_by text REFERENCES "user",
  removed_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK (doi IS NOT NULL OR url IS NOT NULL),
  CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
-- One live entry per DOI (or, without a DOI, per link) in a department, so adding the same paper twice is a no-op.
CREATE UNIQUE INDEX publication_doi ON publication (institution_id,department_id,lower(doi)) WHERE doi IS NOT NULL AND removed_at IS NULL;
CREATE UNIQUE INDEX publication_url ON publication (institution_id,department_id,url) WHERE doi IS NULL AND removed_at IS NULL;
CREATE INDEX publication_department ON publication (institution_id,department_id,year DESC);
CREATE INDEX publication_shared ON publication (institution_id,year DESC) WHERE sharing = 'institution';

GRANT SELECT, INSERT ON publication TO nexus_app;
GRANT UPDATE (removed_by,removed_at) ON publication TO nexus_app;
