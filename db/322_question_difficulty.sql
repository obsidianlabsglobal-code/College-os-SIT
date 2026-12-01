-- AGFT-002: each question version may record the teacher's judged difficulty; earlier versions keep theirs (or none).
ALTER TABLE bank_question_version ADD COLUMN difficulty text CHECK (difficulty IS NULL OR difficulty IN ('easy','medium','hard'));
