-- CR-025: credential verification. When a certificate is issued, the database records a fingerprint of its exact text,
-- so later changes to the stored text are detectable. The office checks a presented credential (its verification code
-- and the details on the copy) against the issue record: issuer, the office holder who issued it, the audit record of
-- issue, the source records listed as evidence, the fingerprint and the presented text. The office then records an
-- outcome with a note; the checks it saw are stored with it. Nothing is decided automatically.
CREATE TABLE certificate_fingerprint (
  institution_id uuid NOT NULL,
  certificate_id uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  recorded text NOT NULL CHECK (recorded IN ('at_issue','backfilled')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,certificate_id),
  -- A fingerprint belongs to its certificate: deleting a certificate row removes its fingerprint with it.
  FOREIGN KEY (institution_id,certificate_id) REFERENCES certificate ON DELETE CASCADE
);

-- Written only by this trigger: the application role can read fingerprints but never write them.
CREATE FUNCTION public.certificate_fingerprint_on_issue() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.state = 'issued' AND (TG_OP = 'INSERT' OR OLD.state = 'draft') THEN
    INSERT INTO public.certificate_fingerprint (institution_id,certificate_id,sha256,recorded)
    VALUES (NEW.institution_id, NEW.id, encode(sha256(convert_to(NEW.body,'UTF8')),'hex'), 'at_issue')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.certificate_fingerprint_on_issue() FROM PUBLIC;
CREATE TRIGGER certificate_fingerprint_on_issue AFTER INSERT OR UPDATE OF state ON certificate
  FOR EACH ROW EXECUTE FUNCTION public.certificate_fingerprint_on_issue();

-- Certificates issued before this migration get a fingerprint now, marked as taken later than issue.
INSERT INTO certificate_fingerprint (institution_id,certificate_id,sha256,recorded)
SELECT institution_id,id,encode(sha256(convert_to(body,'UTF8')),'hex'),'backfilled' FROM certificate WHERE state IN ('issued','revoked');

CREATE TABLE credential_check (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  checked_by text NOT NULL REFERENCES "user",
  code text NOT NULL CHECK (code ~ '^[0-9A-F]{12}$'),
  certificate_id uuid,
  issuer_institution_id uuid REFERENCES institution,
  requested_by text CHECK (requested_by IS NULL OR length(btrim(requested_by)) BETWEEN 1 AND 200),
  presented_holder text NOT NULL CHECK (length(btrim(presented_holder)) BETWEEN 1 AND 120),
  presented_issuer text NOT NULL CHECK (length(btrim(presented_issuer)) BETWEEN 1 AND 160),
  presented_kind text CHECK (presented_kind IS NULL OR presented_kind IN ('bonafide','attendance','results')),
  presented_issued_on date,
  presented_text_sha256 text CHECK (presented_text_sha256 IS NULL OR presented_text_sha256 ~ '^[0-9a-f]{64}$'),
  checks jsonb NOT NULL CHECK (jsonb_typeof(checks)='array' AND jsonb_array_length(checks) BETWEEN 1 AND 20),
  failed integer NOT NULL CHECK (failed >= 0),
  outcome text NOT NULL CHECK (outcome IN ('authentic','not_authentic','needs_follow_up')),
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 1000),
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  -- Deleting a certificate row keeps the office's check record and clears only its link.
  FOREIGN KEY (institution_id,certificate_id) REFERENCES certificate ON DELETE SET NULL (certificate_id),
  CHECK (outcome <> 'authentic' OR failed = 0),
  CHECK (certificate_id IS NULL OR issuer_institution_id = institution_id)
);
CREATE INDEX credential_check_recent ON credential_check (institution_id,checked_at DESC);
CREATE INDEX credential_check_certificate ON credential_check (institution_id,certificate_id,checked_at DESC) WHERE certificate_id IS NOT NULL;

GRANT SELECT ON certificate_fingerprint TO nexus_app;
GRANT SELECT, INSERT ON credential_check TO nexus_app;
