// covers: SL-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { preferences, savePreferences } from "../lib/preferences";
import { readProfile, saveInterests, saveProfile } from "../lib/student-life";
import { formats } from "../lib/locale-format";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const quiet = { large_text: false, reduced_motion: false, discoverable: true };
let savedProfile: { bio: string; interests: string; visibility: string } | undefined;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  savedProfile = (await owner.query("SELECT bio,interests,visibility FROM student_profile WHERE institution_id=$1 AND student_id=$2", [i, as.get("student")!.account])).rows[0];
});
after(async () => {
  const student = as.get("student")!.account;
  if (savedProfile) await owner.query("UPDATE student_profile SET bio=$3,interests=$4,visibility=$5 WHERE institution_id=$1 AND student_id=$2",
    [i, student, savedProfile.bio, savedProfile.interests, savedProfile.visibility]);
  else await owner.query("DELETE FROM student_profile WHERE institution_id=$1 AND student_id=$2", [i, student]);
  await owner.query("DELETE FROM account_preference WHERE institution_id=ANY($1)", [[i, fixtures.otherInstitution]]);
  await Promise.all([db.end(), owner.end()]);
});

test("the shared formatters change dates, times and numbers with the locale", () => {
  const at = new Date("2026-11-30T10:15:00Z"), zone = "Asia/Kolkata";
  const [india, uk, us, kannada] = ["en-IN", "en-GB", "en-US", "kn-IN"].map(l => formats(l, zone));
  assert.equal(india.number(123456.5), "1,23,456.5", "Indian digit grouping");
  assert.equal(us.number(123456.5), "123,456.5");
  assert.match(uk.date(at), /^30 Nov 2026$/);
  assert.match(us.date(at), /^Nov 30, 2026$/);
  assert.notEqual(kannada.dateTime(at), india.dateTime(at), "Kannada month names and day periods");
  assert.match(kannada.date(at), /ನವೆಂ/);
  assert.match(india.time(at), /3:45/, "the institution's time zone, not the server's");
  assert.equal(formats("fr-FR", zone).locale, "en-IN", "an unknown locale falls back to the default");
});

test("a member saves their own locale per institution; leaving it out keeps it, and only known locales are accepted", async () => {
  const student = as.get("student")!, faculty = as.get("faculty")!;
  assert.equal((await preferences(student)).locale, "en-IN", "default");
  await savePreferences(student, { ...quiet, locale: "kn-IN", muted_kinds: ["case"] });
  assert.equal((await preferences(student)).locale, "kn-IN");
  await savePreferences(student, { ...quiet, large_text: true });
  const kept = await preferences(student);
  assert.equal(kept.locale, "kn-IN", "a save without a locale keeps it");
  assert.deepEqual(kept.muted_kinds, ["case"], "a save without mutes keeps them");
  assert.equal(kept.large_text, true);
  await rejects(() => savePreferences(student, { ...quiet, locale: "fr-FR" }));
  await rejects(() => savePreferences({ ...student, role: "admin" }, { ...quiet, locale: "en-US" }), /unavailable|out of date|can do this/);
  await savePreferences(faculty, { ...quiet, locale: "en-US" });
  assert.equal((await preferences(student)).locale, "kn-IN", "each member has their own");
  assert.equal((await preferences({ ...as.get("tenant")!, account: student.account })).locale, "en-IN", "another institution keeps its own");
  const { rows: [{ count }] } = await owner.query("SELECT count(*)::int FROM audit_event WHERE institution_id=$1 AND actor_id=$2 AND action='preferences.updated' AND occurred_at > now()-interval '1 minute'", [i, student.account]);
  assert.ok(count >= 2, "saves are audited");
});

test("interests edited from Settings are the profile's interests, kept with the rest of the profile", async () => {
  const student = as.get("student")!;
  await saveProfile(student, { bio: "Fictional: second-year ECE.", interests: "", visibility: "teachers" });
  await saveInterests(student, { interests: "  robotics, embedded systems  " });
  const profile = await readProfile(student, student.account);
  assert.equal(profile?.interests, "robotics, embedded systems");
  assert.equal(profile?.bio, "Fictional: second-year ECE.", "the description is unchanged");
  assert.equal(profile?.visibility, "teachers", "the visibility is unchanged");
  await rejects(() => saveInterests(student, { interests: "x".repeat(301) }));
  await rejects(() => saveInterests(as.get("faculty")!, { interests: "teaching" }), /unavailable|out of date|can do this/);
  await rejects(() => saveInterests({ ...student, role: "faculty" }, { interests: "x" }), /unavailable|out of date|can do this/);
  await rejects(() => saveInterests({ ...as.get("tenant")!, account: student.account }, { interests: "x" }), /unavailable|out of date|can do this/);  // not a student in that institution
});
