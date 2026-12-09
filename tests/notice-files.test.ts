// Staff documents on notices (9 Dec): files go to exactly the notice's readers, and only real documents are taken.
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { draftNotice, noticeFile, notices, publishNotice } from "../lib/connected";
import { parseDocument, parseDocuments, sniffDocument } from "../lib/files";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

const office = (inner: string) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(`....[Content_Types].xml....${inner}document.xml....`)]);
const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const file = (bytes: Buffer, name: string, type = "") => new File([new Uint8Array(bytes)], name, { type });

test("documents are recognised by their bytes and name together, whatever the phone says the type is", async () => {
  assert.equal(sniffDocument("Circular.docx", office("word/")), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(sniffDocument("marks.XLSX", office("xl/")), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(sniffDocument("slides.pptx", office("ppt/")), "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  assert.equal(sniffDocument("old.doc", Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0])), "application/msword");
  assert.equal(sniffDocument("list.csv", Buffer.from("USN,Name\n4PQ24EE003,Asha\n")), "text/csv");
  assert.equal(sniffDocument("time table.pdf", pdf), "application/pdf");
  assert.equal(sniffDocument("renamed.docx", office("xl/")), null, "an Excel file named .docx is refused");
  assert.equal(sniffDocument("page.html", Buffer.from("<script>alert(1)</script>")), null);
  assert.equal(sniffDocument("page.txt", Buffer.from([0x00, 0x01, 0x02])), null);
  assert.equal(sniffDocument("a.pdf", office("word/")), null);
  assert.equal((await parseDocument(file(office("word/"), "Circular.docx")))?.mime, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.equal(await parseDocument(file(Buffer.alloc(0), "", "application/octet-stream")), null, "an empty picker is no file");
  await assert.rejects(parseDocument(file(Buffer.from("<svg/>"), "x.svg", "image/svg+xml")), /PDF, Word, Excel/);
  await assert.rejects(parseDocuments([1, 2, 3, 4].map(n => file(pdf, `${n}.pdf`)), 3), /at most 3/);
  await assert.rejects(parseDocuments([file(Buffer.concat([pdf.subarray(0, 9), Buffer.alloc(3 * 1024 * 1024), pdf.subarray(9)]), "a.pdf"),
    file(Buffer.concat([pdf.subarray(0, 9), Buffer.alloc(2 * 1024 * 1024), pdf.subarray(9)]), "b.pdf")], 3), /4 MB in all/);
});

test("a course notice's files reach that course, the author and the office, and nobody else", async () => {
  const title = `Revised timetable ${randomUUID()}`;
  const files = [{ filename: "Timetable.docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: office("word/") },
    { filename: "Timetable.pdf", mime: "application/pdf", bytes: pdf }];
  const id = await draftNotice(as.get("faculty")!, title, "Please see the attached timetable.", fixtures.offering, { files });
  const mine = (await notices(as.get("faculty")!, "all")).find(n => n.title === title)!;
  assert.deepEqual(mine.files.map(f => [f.name, f.size]), [["Timetable.docx", files[0].bytes.length], ["Timetable.pdf", pdf.length]]);
  const first = mine.files[0].id;
  assert.equal((await noticeFile(as.get("faculty")!, first))?.filename, "Timetable.docx", "the author reads a draft's files");
  assert.equal(await noticeFile(as.get("student")!, first), undefined, "nobody else reads a draft's files");
  await publishNotice(as.get("faculty")!, id);
  assert.deepEqual((await noticeFile(as.get("student")!, first))?.bytes, files[0].bytes);
  assert.ok(await noticeFile(as.get("admin")!, first), "the office reads every notice");
  assert.equal(await noticeFile(as.get("outsider")!, first), undefined, "a student outside the course does not");
  assert.equal(await noticeFile(as.get("tenant")!, first), undefined, "another college never does");
  assert.equal((await notices(as.get("student")!, "published")).find(n => n.title === title)?.files.length, 2);
});

test("a refused file keeps the whole notice from being saved", async () => {
  const title = `Bad file ${randomUUID()}`;
  await assert.rejects(draftNotice(as.get("admin")!, title, "Fictional", undefined, { files: [{ filename: "x.svg", mime: "image/svg+xml", bytes: Buffer.from("<svg/>") }] }), /PDF, Word/);
  assert.equal((await owner.query("SELECT 1 FROM notice WHERE title=$1", [title])).rowCount, 0);
});
