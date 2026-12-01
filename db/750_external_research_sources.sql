-- FC-022 and FC-021: adapters to an outside publication index and to outside opportunity feeds. Both are switched off
-- unless the deployment's environment allows them (docs/AI_AND_MESSAGING_PROVIDERS.md); these tables only hold what the
-- adapters bring back, with where and when it came from.

-- FC-022: a library entry saved from an outside index keeps the index, the record id there and when it was retrieved.
ALTER TABLE publication DROP CONSTRAINT publication_source_check;
ALTER TABLE publication ADD CONSTRAINT publication_source_check
  CHECK (source IN ('publisher','repository','author','library','department','index'));
ALTER TABLE publication
  ADD COLUMN index_provider text CHECK (index_provider IN ('openalex','fixture')),
  ADD COLUMN index_id text CHECK (index_id IS NULL OR index_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  ADD COLUMN retrieved_at timestamptz;
ALTER TABLE publication ADD CONSTRAINT publication_index_provenance CHECK (
  (index_provider IS NULL) = (index_id IS NULL) AND (index_provider IS NULL) = (retrieved_at IS NULL)
  AND (source = 'index') = (index_provider IS NOT NULL));

-- One row per outside search a member ran: when, which index, and how it ended. The search words are kept only as a
-- one-way key, so a page refresh reuses the answer instead of calling the index again. Kept one day.
CREATE TABLE literature_index_search (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  account_id text NOT NULL REFERENCES "user",
  provider text NOT NULL CHECK (provider IN ('openalex','fixture')),
  query_key text NOT NULL CHECK (query_key ~ '^[0-9a-f]{64}$'),
  outcome text NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending','ok','unavailable')),
  searched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE INDEX literature_index_search_member ON literature_index_search (institution_id,account_id,searched_at DESC);

-- The records an outside search returned, as mapped from the index (public bibliographic data only).
CREATE TABLE literature_index_result (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  search_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 0 AND 49),
  provider text NOT NULL CHECK (provider IN ('openalex','fixture')),
  index_id text NOT NULL CHECK (index_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  retrieved_at timestamptz NOT NULL,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,search_id,position),
  FOREIGN KEY (institution_id,search_id) REFERENCES literature_index_search ON DELETE CASCADE
);

GRANT SELECT, INSERT, DELETE ON literature_index_search, literature_index_result TO nexus_app;
GRANT UPDATE (outcome) ON literature_index_search TO nexus_app;

-- FC-021: outside opportunity feeds (RSS or Atom) the office or a department head adds for a department. The worker reads
-- them only when the environment allows it, and keeps new items as suggestions the department head reviews first.
CREATE TABLE research_feed (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  url text NOT NULL CHECK (url ~ '^https://' AND length(url) <= 500),
  added_by text NOT NULL REFERENCES "user",
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_by text REFERENCES "user",
  removed_at timestamptz,
  next_fetch_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_token uuid,
  lease_until timestamptz,
  last_fetched_at timestamptz,
  last_outcome text CHECK (last_outcome IN ('fetched','timeout','network','too_large','bad_status','invalid_feed','blocked_address')),
  last_item_count integer CHECK (last_item_count >= 0),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,id,department_id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK ((removed_at IS NULL) = (removed_by IS NULL)),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);
CREATE UNIQUE INDEX research_feed_url ON research_feed (institution_id,department_id,url) WHERE removed_at IS NULL;
CREATE INDEX research_feed_due ON research_feed (next_fetch_at) WHERE removed_at IS NULL;

CREATE TABLE research_feed_item (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL,
  feed_id uuid NOT NULL,
  link text NOT NULL CHECK (link ~ '^https?://' AND length(link) <= 500),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 160),
  summary text CHECK (summary IS NULL OR length(btrim(summary)) BETWEEN 1 AND 1200),
  published_on date,
  fetched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'suggested' CHECK (state IN ('suggested','shared','dismissed')),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  call_id uuid,
  PRIMARY KEY (institution_id,id),
  -- De-duplicated by link within a department, across all of its feeds and fetches.
  UNIQUE (institution_id,department_id,link),
  FOREIGN KEY (institution_id,feed_id,department_id) REFERENCES research_feed (institution_id,id,department_id),
  FOREIGN KEY (institution_id,call_id) REFERENCES research_call,
  CHECK ((state = 'suggested') = (decided_at IS NULL)),
  CHECK ((decided_at IS NULL) = (decided_by IS NULL)),
  CHECK ((state = 'shared') = (call_id IS NOT NULL))
);
CREATE INDEX research_feed_item_suggested ON research_feed_item (institution_id,department_id,fetched_at DESC) WHERE state = 'suggested';

-- A shared opportunity that came from a feed keeps the link to the original notice.
ALTER TABLE research_call ADD COLUMN source_link text CHECK (source_link IS NULL OR (source_link ~ '^https?://' AND length(source_link) <= 500));

GRANT SELECT, INSERT ON research_feed TO nexus_app;
GRANT UPDATE (removed_by,removed_at) ON research_feed TO nexus_app;
GRANT SELECT ON research_feed_item TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,call_id) ON research_feed_item TO nexus_app;
GRANT SELECT ON research_feed TO nexus_worker;
GRANT UPDATE (next_fetch_at,lease_token,lease_until,last_fetched_at,last_outcome,last_item_count) ON research_feed TO nexus_worker;
GRANT SELECT, INSERT ON research_feed_item TO nexus_worker;
