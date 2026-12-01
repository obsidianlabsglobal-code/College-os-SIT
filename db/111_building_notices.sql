-- OP-010: the office can address a maintenance or closure notice to one building (a room location). Only people with a class
-- or an approved booking there in the coming days, the office and the principal see it. INSERT is already granted on notice.
ALTER TABLE notice ADD COLUMN building text,
  ADD CONSTRAINT notice_building CHECK (building IS NULL OR (author_role = 'admin' AND kind = 'operational' AND length(btrim(building)) BETWEEN 1 AND 120));
