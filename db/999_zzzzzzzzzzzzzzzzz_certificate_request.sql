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
