-- AGST-015: a student saves the order of their portfolio entries. Entries without a position follow, oldest first.
ALTER TABLE portfolio_item ADD COLUMN position integer CHECK (position IS NULL OR position BETWEEN 1 AND 1000);
GRANT UPDATE (position) ON portfolio_item TO nexus_app;
