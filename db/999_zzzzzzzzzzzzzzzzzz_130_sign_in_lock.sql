-- Wrong passwords for one email, whatever address they come from. Kept for any email that is typed, with or without an account, so
-- a wait says nothing about whether the account exists. A right password removes the row; the clean-up removes it after two days.
CREATE TABLE sign_in_lock (
  email text PRIMARY KEY CHECK (email = lower(btrim(email)) AND length(email) <= 254),
  tries integer NOT NULL CHECK (tries > 0),
  last_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  locked_until timestamptz CHECK (locked_until IS NULL OR locked_until > last_at)
);
CREATE INDEX sign_in_lock_last ON sign_in_lock (last_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON sign_in_lock TO nexus_app;
GRANT SELECT, DELETE ON sign_in_lock TO nexus_worker;
