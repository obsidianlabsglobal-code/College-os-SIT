-- SL-010: the member's own formatting locale for dates, times and numbers. The interface itself stays in English.
ALTER TABLE account_preference
  ADD COLUMN locale text NOT NULL DEFAULT 'en-IN' CHECK (locale IN ('en-IN','en-GB','en-US','kn-IN'));
GRANT UPDATE (locale) ON account_preference TO nexus_app;
