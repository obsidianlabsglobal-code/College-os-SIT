import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { defaultLocale, formatLocales, type FormatLocale } from "./locale-format";
import type { Scope } from "./scope";
import { onlyFor, stale } from "./workflow-error";

// ID-011: the office keeps the college's short name, current academic year, campuses, logo and date and number format
// (locale). Every member can read them. The interface text stays in English.
const unavailable = stale;
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("profile"), shortName: z.string().trim().max(24).optional(),
    academicYear: z.string().trim().regex(/^20\d{2}-\d{2}$/, "Write the academic year like 2026-27.").optional() }),
  z.object({ operation: z.literal("campus-add"), name: z.string().trim().min(1).max(80), address: z.string().trim().max(200).optional() }),
  z.object({ operation: z.literal("campus-retire"), campus: z.uuid() }),
  z.object({ operation: z.literal("locale"), locale: z.enum(formatLocales, "Choose one of the listed formats.") }),
]);

// The office's own, current admin membership, held for the rest of the transaction.
async function office(client: import("pg").PoolClient, scope: Scope) {
  if (scope.role !== "admin") throw onlyFor("admin");
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account]);
  if (!rowCount) throw unavailable();
}

export async function changeInstitution(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  if (x.operation === "profile" && x.academicYear) {
    const [from, to] = x.academicYear.split("-").map(Number);
    if ((from + 1) % 100 !== to) throw new WorkflowError("The second year must follow the first, like 2026-27.");
  }
  return transaction(async client => {
    await office(client, scope);
    let id: string = scope.institution;
    if (x.operation === "profile") {
      await client.query(`INSERT INTO institution_profile (institution_id,short_name,academic_year,updated_by) VALUES ($1,$2,$3,$4)
        ON CONFLICT (institution_id) DO UPDATE SET short_name=EXCLUDED.short_name,academic_year=EXCLUDED.academic_year,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
        [scope.institution, x.shortName || null, x.academicYear || null, scope.account]);
    } else if (x.operation === "locale") {
      await client.query(`INSERT INTO institution_profile (institution_id,locale,updated_by) VALUES ($1,$2,$3)
        ON CONFLICT (institution_id) DO UPDATE SET locale=EXCLUDED.locale,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
        [scope.institution, x.locale, scope.account]);
      await audit(client, scope, id, "college.locale_set");
      return id;
    } else if (x.operation === "campus-add") {
      try {
        id = (await client.query<{ id: string }>("INSERT INTO campus (institution_id,name,address) VALUES ($1,$2,$3) RETURNING id",
          [scope.institution, x.name, x.address || null])).rows[0].id;
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new WorkflowError("A campus with this name already exists.");
        throw error;
      }
    } else {
      const { rowCount: n } = await client.query("UPDATE campus SET retired_at=clock_timestamp() WHERE institution_id=$1 AND id=$2 AND retired_at IS NULL",
        [scope.institution, x.campus]);
      if (!n) throw unavailable();
      id = x.campus;
    }
    await audit(client, scope, id, `institution.${x.operation}`);
    return id;
  });
}

export async function institutionProfile(scope: Scope) {
  const { rows: [profile] } = await db.query<{ name: string; timezone: string; short_name: string | null; academic_year: string | null; locale: FormatLocale;
    logo: { width: number; height: number; bytes: number; uploaded_at: Date } | null }>(`
    SELECT i.name,i.timezone,p.short_name,p.academic_year,coalesce(p.locale,'${defaultLocale}') AS locale,
      (SELECT json_build_object('width',l.width,'height',l.height,'bytes',octet_length(l.bytes),'uploaded_at',l.uploaded_at) FROM institution_logo l WHERE l.institution_id=i.id) AS logo
    FROM institution i LEFT JOIN institution_profile p ON p.institution_id=i.id
    WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=i.id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)`,
    [scope.institution, scope.account, scope.role]);
  if (!profile) return null;
  const { rows: campuses } = await db.query<{ id: string; name: string; address: string | null }>(
    "SELECT id,name,address FROM campus WHERE institution_id=$1 AND retired_at IS NULL ORDER BY name", [scope.institution]);
  return { ...profile, logo: profile.logo && { ...profile.logo, uploaded_at: new Date(profile.logo.uploaded_at) }, campuses };
}

/** The college's own date and number format (en-IN until the office picks another). */
export async function collegeLocale(institution: string): Promise<FormatLocale> {
  const value = (await db.query<{ locale: string }>("SELECT locale FROM institution_profile WHERE institution_id=$1", [institution])).rows[0]?.locale;
  return formatLocales.find(l => l === value) ?? defaultLocale;
}

export type Branding = { short_name: string | null; logo_version: string | null };
/** SQL for `collegeBranding`: $1 institution, $2 account, $3 role. */
export const brandingSql = `SELECT p.short_name,(SELECT (extract(epoch FROM l.uploaded_at)*1000)::bigint::text FROM institution_logo l WHERE l.institution_id=$1) AS logo_version
    FROM institution i LEFT JOIN institution_profile p ON p.institution_id=i.id
    WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=i.id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)`;
/** What the app header shows for a member's college: its short name and, when there is one, a version stamp for the logo. */
export async function collegeBranding(scope: Scope) {
  return (await db.query<Branding>(brandingSql, [scope.institution, scope.account, scope.role])).rows[0] ?? null;
}

// --- Logo -------------------------------------------------------------------------------------------------------------
// A PNG, JPEG or WebP picture of up to 256 KB and between 32 and 2048 pixels on each side. The type and size come from the
// file's own bytes; the name's extension and the browser's stated type must agree. SVG and anything else are refused.
export const maxLogoBytes = 256 * 1024;
export type LogoMime = "image/png" | "image/jpeg" | "image/webp";
export type Logo = { mime: LogoMime; bytes: Buffer; width: number; height: number };
const logoRefusal = "Upload a PNG, JPEG or WebP picture of up to 256 KB, between 32 and 2048 pixels on each side. SVG files are not accepted.";
const logoRules: Record<LogoMime, { extension: RegExp; stated: string[] }> = {
  "image/png": { extension: /\.png$/i, stated: ["image/png"] },
  "image/jpeg": { extension: /\.jpe?g$/i, stated: ["image/jpeg", "image/jpg", "image/pjpeg"] },
  "image/webp": { extension: /\.webp$/i, stated: ["image/webp"] },
};
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pngEnd = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

/** The picture type and pixel size its bytes show, or null when they are not a whole PNG, JPEG or WebP picture. */
export function readLogoImage(bytes: Buffer): { mime: LogoMime; width: number; height: number } | null {
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(pngSignature) && bytes.subarray(12, 16).toString("latin1") === "IHDR" && bytes.subarray(-8).equals(pngEnd))
    return { mime: "image/png", width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes.subarray(-64).includes(Buffer.from([0xff, 0xd9]))) {
    // Walk the markers to the frame header (SOF0–SOF15, except DHT C4, JPG C8 and DAC CC), which holds the size.
    for (let i = 2; i + 9 < bytes.length;) {
      if (bytes[i] !== 0xff) return null;
      const marker = bytes[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += 2; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { mime: "image/jpeg", height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
      if (marker === 0xd9 || marker === 0xda) return null;
      i += 2 + bytes.readUInt16BE(i + 2);
    }
    return null;
  }
  if (bytes.length >= 30 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP"
      && bytes.readUInt32LE(4) + 8 <= bytes.length) {
    const chunk = bytes.subarray(12, 16).toString("latin1");
    if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a)
      return { mime: "image/webp", width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      return { mime: "image/webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") return { mime: "image/webp", width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  }
  return null;
}

/** Checks an uploaded logo; null when no file was chosen. */
export async function parseLogo(entry: FormDataEntryValue | null): Promise<Logo | null> {
  if (!(entry instanceof File) || (entry.size === 0 && (entry.type === "application/octet-stream" || entry.type === ""))) return null;
  if (!entry.size || entry.size > maxLogoBytes) throw new WorkflowError(logoRefusal);
  const bytes = Buffer.from(await entry.arrayBuffer());
  const image = readLogoImage(bytes);
  if (!image) throw new WorkflowError(logoRefusal);
  const rule = logoRules[image.mime];
  if (!rule.extension.test(entry.name) || (entry.type && !rule.stated.includes(entry.type.toLowerCase()))) throw new WorkflowError(logoRefusal);
  if ([image.width, image.height].some(side => side < 32 || side > 2048)) throw new WorkflowError(logoRefusal);
  return { ...image, bytes };
}

/** The office replaces the college's logo, or removes it with `null`. */
export async function changeCollegeLogo(scope: Scope, logo: Logo | null) {
  if (scope.role !== "admin") throw onlyFor("admin");
  if (logo) {
    const image = readLogoImage(logo.bytes);  // re-read: callers must pass checked bytes
    if (!image || image.mime !== logo.mime || logo.bytes.length > maxLogoBytes || [image.width, image.height].some(side => side < 32 || side > 2048))
      throw new WorkflowError(logoRefusal);
  }
  return transaction(async client => {
    await office(client, scope);
    if (logo) {
      const image = readLogoImage(logo.bytes)!;
      await client.query(`INSERT INTO institution_logo (institution_id,mime,bytes,width,height,uploaded_by) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (institution_id) DO UPDATE SET mime=EXCLUDED.mime,bytes=EXCLUDED.bytes,width=EXCLUDED.width,height=EXCLUDED.height,
          uploaded_by=EXCLUDED.uploaded_by,uploaded_at=clock_timestamp()`,
        [scope.institution, image.mime, logo.bytes, image.width, image.height, scope.account]);
      await audit(client, scope, scope.institution, "college.logo_set");
    } else {
      const { rowCount } = await client.query("DELETE FROM institution_logo WHERE institution_id=$1", [scope.institution]);
      if (!rowCount) throw new WorkflowError("There is no logo to remove.");
      await audit(client, scope, scope.institution, "college.logo_removed");
    }
  });
}

/** The logo file, for the college's own current members only. */
export async function collegeLogo(scope: Scope): Promise<{ mime: LogoMime; bytes: Buffer } | null> {
  const { rows: [logo] } = await db.query<{ mime: LogoMime; bytes: Buffer }>(`SELECT l.mime,l.bytes FROM institution_logo l
    WHERE l.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=l.institution_id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)`,
    [scope.institution, scope.account, scope.role]);
  return logo ?? null;
}
