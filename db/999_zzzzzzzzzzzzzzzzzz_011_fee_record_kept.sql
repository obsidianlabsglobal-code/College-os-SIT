-- A bus fee record belongs to the student, not to the stop they ride from (Dec 24). It hung on transport_choice, so clearing
-- a choice of a stop that left the bus list failed whenever the office had recorded a fee, and the whole sheet import with
-- it. The record now stays when the choice goes. Its key (one row per student and college) is unchanged, so the previous
-- build reads and writes it as before.
-- Both tables first, in the order a fee being saved takes them, so the change waits for that request instead of deadlocking with it.
LOCK TABLE transport_choice, transport_fee_status IN ACCESS EXCLUSIVE MODE;
ALTER TABLE transport_fee_status
  DROP CONSTRAINT transport_fee_status_institution_id_student_id_fkey,
  ADD CONSTRAINT transport_fee_status_institution FOREIGN KEY (institution_id) REFERENCES institution,
  ADD CONSTRAINT transport_fee_status_student FOREIGN KEY (student_id) REFERENCES "user";
