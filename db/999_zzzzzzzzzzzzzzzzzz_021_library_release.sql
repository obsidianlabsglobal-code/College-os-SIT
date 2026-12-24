-- OP-004: the library desk stops waiting for someone who does not collect their copy (Dec 24). The hold ends as 'cancelled', the
-- outcome the previous build already knows, with who released it and why.
ALTER TABLE library_hold ADD COLUMN released_by text REFERENCES "user",
  ADD COLUMN release_reason text CHECK (length(btrim(release_reason)) BETWEEN 1 AND 300),
  ADD CONSTRAINT library_hold_release CHECK ((released_by IS NULL)=(release_reason IS NULL) AND (released_by IS NULL OR outcome IS NOT DISTINCT FROM 'cancelled'));
GRANT UPDATE (released_by,release_reason) ON library_hold TO nexus_app;
