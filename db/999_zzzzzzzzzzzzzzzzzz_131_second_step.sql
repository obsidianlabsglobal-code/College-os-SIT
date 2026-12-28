-- An optional second step at sign-in (authenticator app and backup codes) for office, HOD and principal accounts, kept by the
-- sign-in library's own plugin. The secret and the backup codes are stored encrypted by the library. Off for everyone until a person
-- switches it on; an older release that does not know these columns keeps working.
ALTER TABLE "user" ADD COLUMN "twoFactorEnabled" boolean DEFAULT false;
CREATE TABLE "twoFactor" (
  "id" text PRIMARY KEY,
  "secret" text NOT NULL,
  "backupCodes" text NOT NULL,
  "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "verified" boolean DEFAULT true,
  "failedVerificationCount" integer DEFAULT 0,
  "lockedUntil" timestamptz
);
CREATE UNIQUE INDEX "twoFactor_userId_idx" ON "twoFactor" ("userId");
GRANT SELECT, INSERT, UPDATE, DELETE ON "twoFactor" TO nexus_app;
