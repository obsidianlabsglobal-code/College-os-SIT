-- AI-020: a person may ask a failed AURA chat request again once. The new request records which one it retries; the
-- unique key makes a double-submitted retry return the same request instead of creating two. Retries never use a model.
ALTER TABLE aura_request ADD COLUMN retry_of uuid;
ALTER TABLE aura_request ADD FOREIGN KEY (institution_id,retry_of) REFERENCES aura_request;
ALTER TABLE aura_request ADD UNIQUE (institution_id,retry_of);
