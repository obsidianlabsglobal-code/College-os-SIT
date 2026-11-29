-- AI-020: an owner can prepare an expired or cancelled event preview again. The new preview records which one it
-- retries; the unique key makes a double-submitted retry return the same preview instead of creating two.
ALTER TABLE aura_task ADD COLUMN retry_of uuid;
ALTER TABLE aura_task ADD FOREIGN KEY (institution_id,retry_of) REFERENCES aura_task;
ALTER TABLE aura_task ADD UNIQUE (institution_id,retry_of);
