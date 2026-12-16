-- A student's certificate request carries through to the certificate: the office prepares the certificate from the request,
-- issuing it resolves the request in the same transaction, and the student is told in the app when a request is resolved or declined.

-- A certificate may name the request it answers. The key includes the student, so a certificate can only answer that
-- student's own request in the same college; one request gives at most one certificate.
ALTER TABLE service_request ADD CONSTRAINT service_request_student_key UNIQUE (institution_id,id,student_id);
ALTER TABLE certificate ADD COLUMN request_id uuid,
  ADD CONSTRAINT certificate_request FOREIGN KEY (institution_id,request_id,student_id)
    REFERENCES service_request (institution_id,id,student_id) ON DELETE SET NULL (request_id);
CREATE UNIQUE INDEX certificate_one_per_request ON certificate (institution_id,request_id) WHERE request_id IS NOT NULL;

-- In-app notice to the student when their request is closed (no e-mail, text or phone alert).
INSERT INTO automation_rule (key,event_type,title,authority,workflow) VALUES
  ('request-resolved-notify','service_request.resolved','Tell the student their request has been resolved','L3','requests'),
  ('request-declined-notify','service_request.declined','Tell the student their request has been declined','L3','requests');

-- A draft prepared from a request is discarded when that request closes another way (declined, or resolved without it),
-- so it can neither be issued afterwards nor sit as a draft forever. Issuing marks the certificate issued before the request
-- is resolved, so an issued (or revoked) certificate is never touched. The discard is recorded against the person who closed
-- the request. The application role itself still cannot delete certificates.
CREATE FUNCTION public.certificate_discard_on_request_close() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  WITH gone AS (DELETE FROM public.certificate WHERE institution_id=NEW.institution_id AND request_id=NEW.id AND state='draft' RETURNING id,student_id)
  INSERT INTO public.audit_event (institution_id,actor_id,entity_id,action,subject_id)
  SELECT NEW.institution_id,NEW.handled_by,gone.id,'certificate.discarded',gone.student_id FROM gone WHERE NEW.handled_by IS NOT NULL;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.certificate_discard_on_request_close() FROM PUBLIC;
CREATE TRIGGER certificate_discard_on_request_close AFTER UPDATE OF status ON service_request
  FOR EACH ROW WHEN (NEW.status IN ('resolved','declined') AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.certificate_discard_on_request_close();
