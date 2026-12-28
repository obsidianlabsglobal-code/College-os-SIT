// covers: ID-011, SL-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { changeCollegeLogo, changeInstitution, collegeBranding, collegeLocale, collegeLogo, institutionProfile, maxLogoBytes, parseLogo,
  readLogoImage, type Logo } from "../lib/institution-profile";
import { localeChoice, preferences, savePreferences } from "../lib/preferences";
import { formats } from "../lib/locale-format";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution: string = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const refused = (run: () => Promise<unknown>, pattern: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && pattern.test((e as Error).message));
const quiet = { large_text: false, reduced_motion: false, discoverable: true };

/** A real, decodable PNG of one colour. */
function png(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;  // 8-bit RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x3a)]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}
/** JPEG markers up to the frame header, then the end marker: enough for the size check. */
const jpeg = (width: number, height: number) => {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(32), Buffer.from([0xff, 0xd9])]);
};
/** A lossless WebP header (VP8L) carrying the size. */
const webp = (width: number, height: number) => {
  const body = Buffer.alloc(13);
  body.write("VP8L", 0, "latin1"); body.writeUInt32LE(5, 4); body[8] = 0x2f; body.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 9);
  const out = Buffer.concat([Buffer.from("RIFF", "latin1"), Buffer.alloc(4), Buffer.from("WEBP", "latin1"), body, Buffer.alloc(8)]);
  out.writeUInt32LE(out.length - 8, 4);
  return out;
};
const file = (bytes: Buffer, name: string, type: string) => new File([new Uint8Array(bytes)], name, { type });
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>');

let savedLocale: string | undefined;
before(async () => {
  for (const alias of ["admin", "faculty", "student", "principal", "hod", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  savedLocale = (await owner.query("SELECT locale FROM institution_profile WHERE institution_id=$1", [f.institution])).rows[0]?.locale;
});
after(async () => {
  await owner.query("DELETE FROM institution_logo WHERE institution_id=ANY($1)", [[f.institution, f.otherInstitution]]);
  if (savedLocale) await owner.query("UPDATE institution_profile SET locale=$2 WHERE institution_id=$1", [f.institution, savedLocale]);
  else await owner.query("DELETE FROM institution_profile WHERE institution_id=$1 AND short_name IS NULL AND academic_year IS NULL", [f.institution]);
  await owner.query("DELETE FROM account_preference WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, [id.get("student"), id.get("faculty")]]);
  await Promise.all([db.end(), owner.end()]);
});

test("a logo is read from its own bytes: PNG, JPEG and WebP with their size; SVG and anything else is not a logo", async () => {
  assert.deepEqual(readLogoImage(png(120, 48)), { mime: "image/png", width: 120, height: 48 });
  assert.deepEqual(readLogoImage(jpeg(300, 100)), { mime: "image/jpeg", width: 300, height: 100 });
  assert.deepEqual(readLogoImage(webp(64, 200)), { mime: "image/webp", width: 64, height: 200 });
  assert.equal(readLogoImage(svg), null);
  assert.equal(readLogoImage(png(64, 64).subarray(0, 40)), null, "a cut-off PNG");

  assert.equal(await parseLogo(null), null, "no file chosen");
  assert.equal(await parseLogo(file(Buffer.alloc(0), "", "application/octet-stream")), null, "the browser's empty file field");
  assert.equal((await parseLogo(file(png(96, 96), "crest.png", "image/png")))?.mime, "image/png");
  assert.equal((await parseLogo(file(jpeg(96, 96), "crest.JPG", "image/jpeg")))?.width, 96);
  assert.equal((await parseLogo(file(webp(96, 40), "crest.webp", "image/webp")))?.height, 40);
  for (const [bytes, name, type, why] of [
    [svg, "crest.svg", "image/svg+xml", "SVG"],
    [svg, "crest.png", "image/png", "SVG named as a PNG"],
    [png(96, 96), "crest.jpg", "image/jpeg", "PNG bytes named as a JPEG"],
    [png(96, 96), "crest.png", "image/gif", "a stated type that disagrees"],
    [png(16, 16), "tiny.png", "image/png", "smaller than 32 pixels"],
    [png(2100, 40), "wide.png", "image/png", "wider than 2048 pixels"],
    [Buffer.concat([png(64, 64), Buffer.alloc(maxLogoBytes)]), "big.png", "image/png", "over 256 KB"],
    [Buffer.from("GIF89a"), "crest.gif", "image/gif", "GIF"],
  ] as const) await refused(() => parseLogo(file(bytes, name, type)), /PNG, JPEG or WebP/).catch(e => { throw new Error(`${why}: ${e}`); });
});

test("only the college's own office sets and removes its logo; only its own current members can read it; every change is audited", async () => {
  const admin = as("admin", "admin"), logo: Logo = { ...readLogoImage(png(160, 64))!, bytes: png(160, 64) } as Logo;
  await owner.query("DELETE FROM institution_logo WHERE institution_id=ANY($1)", [[f.institution, f.otherInstitution]]);
  for (const who of [as("faculty", "faculty"), as("student", "student"), as("principal", "principal"), as("hod", "hod"), { ...admin, institution: f.otherInstitution },
    { ...admin, role: "faculty" as const }])
    await refused(() => changeCollegeLogo(who, logo), /unavailable|out of date|can do this/);
  await refused(() => changeCollegeLogo(admin, { mime: "image/png", bytes: svg, width: 64, height: 64 }), /PNG, JPEG or WebP/);  // checked again, whatever the caller says
  await refused(() => changeCollegeLogo(admin, null), /no logo to remove/);
  assert.equal((await collegeBranding(as("student", "student")))?.logo_version, null);

  await changeCollegeLogo(admin, logo);
  const stored = await collegeLogo(as("student", "student"));
  assert.equal(stored?.mime, "image/png");
  assert.ok(stored?.bytes.equals(png(160, 64)), "the student reads the same bytes back");
  for (const member of [as("faculty", "faculty"), as("principal", "principal"), admin]) assert.ok(await collegeLogo(member), "every member of the college");
  const version = (await collegeBranding(as("faculty", "faculty")))?.logo_version;
  assert.match(version ?? "", /^\d+$/);
  const profile = (await institutionProfile(admin))!;
  assert.deepEqual([profile.logo?.width, profile.logo?.height, profile.logo?.bytes], [160, 64, png(160, 64).length]);

  // Another college's logo stays with that college, both ways.
  await owner.query("INSERT INTO institution_logo (institution_id,mime,bytes,width,height,uploaded_by) VALUES ($1,'image/png',$2,64,64,$3)",
    [f.otherInstitution, png(64, 64), id.get("tenant")]);
  assert.equal(await collegeLogo({ ...as("student", "student"), institution: f.otherInstitution }), null, "not a member there");
  assert.equal(await collegeBranding({ ...as("student", "student"), institution: f.otherInstitution }), null);
  assert.equal(await collegeLogo(as("tenant", "student", f.institution)), null, "the other college's student cannot read this college's logo");
  assert.ok((await collegeLogo(as("tenant", "student", f.otherInstitution)))?.bytes.equals(png(64, 64)), "and reads only their own");
  assert.equal(await collegeLogo({ ...as("student", "student"), role: "admin" }), null, "a role the account does not hold");

  await changeCollegeLogo(admin, { ...readLogoImage(jpeg(200, 80))!, bytes: jpeg(200, 80) } as Logo);
  assert.equal((await collegeLogo(admin))?.mime, "image/jpeg", "a new logo replaces the old one");
  assert.notEqual((await collegeBranding(admin))?.logo_version, undefined);
  await refused(() => changeCollegeLogo(as("faculty", "faculty"), null), /unavailable|out of date|can do this/);
  await changeCollegeLogo(admin, null);
  assert.equal(await collegeLogo(as("student", "student")), null);
  assert.equal((await collegeBranding(as("student", "student")))?.logo_version, null);
  assert.equal((await institutionProfile(admin))!.logo, null);
  const { rows } = await owner.query<{ action: string; n: number }>(`SELECT action,count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND actor_id=$2
    AND action LIKE 'college.logo%' AND occurred_at > now()-interval '1 minute' GROUP BY action ORDER BY action`, [f.institution, admin.account]);
  assert.deepEqual(rows.map(r => [r.action, r.n >= (r.action === "college.logo_set" ? 2 : 1)]), [["college.logo_removed", true], ["college.logo_set", true]]);
});

test("the office picks the college's date and number format; members follow it unless they chose their own; en-IN stays the default", async () => {
  const admin = as("admin", "admin"), student = as("student", "student"), faculty = as("faculty", "faculty");
  await owner.query("DELETE FROM account_preference WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, [student.account, faculty.account]]);
  await owner.query("UPDATE institution_profile SET locale='en-IN' WHERE institution_id=$1", [f.institution]);
  const at = new Date("2026-11-30T10:15:00Z"), zone = "Asia/Kolkata";

  // Default: unchanged from before this setting existed.
  assert.equal(await collegeLocale(f.institution), "en-IN");
  assert.equal((await preferences(student)).locale, "en-IN");
  const india = formats(await collegeLocale(f.institution), zone);
  assert.deepEqual([india.date(at), india.number(123456.5)], ["30 Nov 2026", "1,23,456.5"]);

  for (const who of [faculty, student, as("principal", "principal"), as("hod", "hod"), { ...admin, institution: f.otherInstitution }])
    await refused(() => changeInstitution(who, { operation: "locale", locale: "en-US" }), /unavailable|out of date|can do this/);
  await refused(() => changeInstitution(admin, { operation: "locale", locale: "fr-FR" }), /Choose one of the listed formats/);

  await savePreferences(faculty, { ...quiet, locale: "kn-IN" });  // the teacher's own choice
  await changeInstitution(admin, { operation: "locale", locale: "en-US" });
  assert.equal((await institutionProfile(student))!.locale, "en-US", "every member reads the college's format");
  assert.equal(await collegeLocale(f.institution), "en-US", "persisted");
  assert.equal(await collegeLocale(f.otherInstitution), "en-IN", "another college keeps its own");
  const followed = await localeChoice(student);
  assert.deepEqual([followed.preferences.locale, followed.own, followed.college], ["en-US", null, "en-US"], "the student follows the college");
  assert.equal(formats(followed.preferences.locale, zone).date(at), "Nov 30, 2026");
  assert.equal(formats(followed.preferences.locale, zone).number(123456.5), "123,456.5");
  assert.equal((await preferences(faculty)).locale, "kn-IN", "a member's own choice still wins");

  await savePreferences(student, { ...quiet, locale: "en-GB" });
  assert.equal((await localeChoice(student)).own, "en-GB");
  await savePreferences(student, { ...quiet, locale: "en-US" });
  assert.equal((await localeChoice(student)).own, null, "picking the college format follows the college again");
  await changeInstitution(admin, { operation: "locale", locale: "kn-IN" });
  assert.equal((await preferences(student)).locale, "kn-IN", "so a later change reaches the student");
  assert.match(formats("kn-IN", zone).date(at), /ನವೆಂ/);

  await changeInstitution(admin, { operation: "locale", locale: "en-IN" });
  assert.equal((await preferences(student)).locale, "en-IN");
  const { rows: [{ n }] } = await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND actor_id=$2 AND action='college.locale_set' AND occurred_at > now()-interval '1 minute'",
    [f.institution, admin.account]);
  assert.ok(n >= 3, "each change is audited");
});
