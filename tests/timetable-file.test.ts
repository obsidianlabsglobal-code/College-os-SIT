// covers: timetable upload readers (Excel, Word, CSV, PDF, photo) and strict matching
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readCsv, readDocx, readXlsx, writeXlsx } from "../lib/office-files";
import { readPdf } from "../lib/timetable-pdf";
import { readPhoto, photoReaderOn } from "../lib/timetable-photo";
import { readTimetableTables } from "../lib/timetable-file";
import { cellEntries, entryProblems, headerTimes, readDraft, type ClassContext, type Draft } from "../lib/timetable-draft";
import { defaultPeriods } from "../lib/timetable-periods";

// Test copies of a real timetable: SIT EEE Semester V, odd semester 2026-27 (made from the official sheet's photo).
const fixture = (ext: string) => readFileSync(`tests/fixtures/timetable/sit-eee-sem5.${ext}`);
const ctx: ClassContext = {
  sectionName: "EEE A", periods: defaultPeriods,
  subjects: [
    { id: "o-mgmt", name: "Management", code: "BEE501", teachers: [{ id: "t-swaroop", name: "Swaroop N S" }] },
    { id: "o-pe", name: "Power Electronics", code: null, teachers: [{ id: "t-lokesh", name: "Lokesh M" }] },
  ],
  staff: [{ id: "t-swaroop", name: "Swaroop N S" }, { id: "t-lokesh", name: "Lokesh M" }, { id: "t-girish", name: "Girish K M" }, { id: "t-hks", name: "Hemanth Kumar S" }],
  batches: [],
};
const ok = (d: Draft | { error: string }) => { assert.ok(!("error" in d), "error" in d ? d.error : ""); return d as Draft; };
const sig = (d: Draft, spans = true) => d.cells.map(c => `${c.day}.${c.slot}${spans ? `x${c.span}` : ""}:${c.entries.map(e => `${e.subject}/${e.teacher}/${e.batch}`).join("+")}`);

test("Excel: the week, merged labs, breaks, period times, room and course list are read", () => {
  const draft = ok(readDraft(readXlsx(fixture("xlsx")), ctx, "sit.xlsx"));
  assert.equal(draft.room, "217");
  assert.deepEqual(draft.filePeriods?.map(p => `${p.label} ${p.start}-${p.end} ${p.kind}`), [
    "P1 09:00-09:55 class", "P2 09:55-10:50 class", "Break 10:50-11:10 break", "P3 11:10-12:05 class", "P4 12:05-13:00 class",
    "Lunch 13:00-13:45 break", "P5 13:45-14:40 class", "P6 14:40-15:35 class", "P7 15:35-16:30 class"]);
  assert.equal(draft.useFilePeriods, true, "the file's own times are offered when they differ");
  assert.equal(draft.cells.length, 30, "five days, six or seven cells a day, no break cells");
  const cell = (day: number, slot: number) => draft.cells.find(c => c.day === day && c.slot === slot)!;
  // Matched by code to a class subject; the subject's only teacher comes with it.
  assert.deepEqual(cell(1, 0).entries.map(e => [e.subject, e.teacher]), [["o-mgmt", "t-swaroop"]]);
  // "BEE503" is "Power Electronics" in the file's course list, and the class has that subject by name.
  assert.deepEqual(cell(1, 1).entries.map(e => [e.subject, e.teacher]), [["o-pe", "t-lokesh"]]);
  // Mini Project (BEE586) spans P5-P6, the class doesn't have it yet: offered as a new subject from the course list.
  assert.deepEqual([cell(1, 4).span, cell(1, 4).entries[0].subject], [2, "new:code:bee586"]);
  // Research Methodology: Girish K M is the only teacher the course list names, and he has an account.
  assert.equal(cell(1, 3).entries[0].teacher, "t-girish");
  // Thursday lab: two batches at once; PE Lab is the course list's "PE Lab"; SS & DSP Lab isn't on it.
  const lab = cell(4, 4);
  assert.deepEqual(lab.entries.map(e => [e.text, e.subject, e.batch]), [["PE Lab", "new:code:beel504", "new:b1"], ["SS & DSP Lab", "", "new:b2"]]);
  assert.equal(lab.entries[1].teacher, "t-girish", "GKM in the cell's initials points to one teacher");
  // Mentoring and Library are not subjects: left for the person to pick or leave out.
  assert.deepEqual(cell(3, 6).entries.map(e => [e.text, e.subject]), [["Mentoring", ""]]);
  assert.deepEqual(entryProblems(cell(3, 6).entries[0], cell(3, 6), draft), ["Pick the subject", "Pick the teacher"]);
  // A teacher the file names who has no account yet is kept as "hasn't joined yet", with the file's name.
  assert.deepEqual([cell(1, 2).entries[0].teacher, cell(1, 2).entries[0].teacherHint], ["pending:Dr. Sheila H", "Dr. Sheila H"]);
  assert.deepEqual(entryProblems(cell(1, 2).entries[0], cell(1, 2), draft), []);
  assert.deepEqual(draft.subjects.map(s => s.code ?? s.name).sort(), ["BEE502", "BEE515C", "BEE586", "BEEL504", "BESK508", "BPEK559", "BRMK557", "English"]);
});

test("Word, CSV and PDF copies of the same timetable read the same week as the Excel copy", async () => {
  const excel = ok(readDraft(readXlsx(fixture("xlsx")), ctx, "x"));
  assert.deepEqual(sig(ok(readDraft(readDocx(fixture("docx")), ctx, "x"))), sig(excel), "Word keeps merged cells as spans");
  assert.deepEqual(sig(ok(readDraft(readCsv(fixture("csv").toString("utf8")), ctx, "x")), false), sig(excel, false), "CSV has no merges, so spans are one period");
  const pdf = ok(readDraft(await readPdf(fixture("pdf")), ctx, "x"));
  assert.deepEqual(sig(pdf, false), sig(excel, false));
  assert.equal(pdf.room, "217");
  assert.deepEqual(pdf.filePeriods, excel.filePeriods);
});

test("strict matching: an ambiguous short name, an unknown word or a shared name is never guessed", () => {
  const table = { title: "", rows: [
    [{ text: "Day", span: 1 }, { text: "1", span: 1 }, { text: "2", span: 1 }, { text: "3", span: 1 }],
    [{ text: "Mon", span: 1 }, { text: "PE", span: 1 }, { text: "Sports", span: 1 }, { text: "BEE501 (RR)", span: 1 }],
    [{ text: "Tue", span: 1 }, { text: "", span: 1 }, { text: "Management", span: 1 }, { text: "", span: 1 }],
    [], [{ text: "Course Code", span: 1 }, { text: "Acronym", span: 1 }, { text: "Course Title", span: 1 }, { text: "Faculty Name", span: 1 }],
    [{ text: "BEE503", span: 1 }, { text: "PE", span: 1 }, { text: "Power Electronics", span: 1 }, { text: "Dr. Lokesh M", span: 1 }],
    [{ text: "BPEK559", span: 1 }, { text: "PE", span: 1 }, { text: "Physical Education", span: 1 }, { text: "Dr. Raghavendra R", span: 1 }],
  ] };
  const twins: ClassContext = { ...ctx, staff: [...ctx.staff, { id: "t-r1", name: "Raghavendra R" }, { id: "t-r2", name: "Ravi Rao" }] };
  const draft = ok(readDraft([table], twins, "x.csv"));
  const at = (day: number, slot: number) => draft.cells.find(c => c.day === day && c.slot === slot)!.entries[0];
  assert.equal(at(1, 0).subject, "", "PE is the short name of two subjects in the course list");
  assert.equal(at(1, 1).subject, "", "Sports matches nothing");
  assert.equal(at(1, 2).subject, "o-mgmt");
  assert.equal(at(1, 2).teacher, "", "RR fits two teachers, and the subject's own teacher isn't named: the person chooses");
  assert.equal(at(2, 1).subject, "o-mgmt", "an exact subject name matches");
  assert.equal(draft.filePeriods, null);
  assert.match(draft.notes.join(" "), /placed on the college's periods in order/);
});

test("a cell that names its subject and its teacher needs no question", () => {
  const both: ClassContext = { ...ctx, subjects: [
    { id: "o-itp", name: "Introduction to Programming", code: "24CS101", teachers: [{ id: "t-rohan", name: "Rohan Roy" }] },
    { id: "o-calc", name: "Calculus", code: "24MA101", teachers: [{ id: "t-rohan", name: "Rohan Roy" }, { id: "t-meera", name: "Meera Iyer" }] },
    { id: "o-new", name: "Technical English", code: "24EN101", teachers: [] }],
    staff: [{ id: "t-rohan", name: "Rohan Roy" }, { id: "t-meera", name: "Meera Iyer" }] };
  const read = (...texts: string[]) => {
    const draft = ok(readDraft(readCsv(`Day,P1,P2,P3,P4,P5,P6\nMonday,${texts.map(t => `"${t}"`).join(",")}\nTuesday,24CS101\n`), both, "x.csv"));
    return draft.cells.filter(c => c.day === 1).map(c => [c.entries[0].subject, c.entries[0].teacher, c.entries[0].teacherHint, entryProblems(c.entries[0], c, draft).length]);
  };
  assert.deepEqual(read("Introduction to Programming (Rohan Roy)", "24CS101", "Calculus (Prof. Meera Iyer)", "24MA101 - Meera Iyer", "Calculus\nMeera Iyer", "Calculus / Rohan Roy"), [
    ["o-itp", "t-rohan", "", 0], ["o-itp", "t-rohan", "", 0], ["o-calc", "t-meera", "", 0], ["o-calc", "t-meera", "", 0], ["o-calc", "t-meera", "", 0], ["o-calc", "t-rohan", "", 0]]);
  // Another teacher than the subject's own is taken at the file's word; a teacher without an account is kept by name.
  assert.deepEqual(read("Introduction to Programming (Meera Iyer)", "24CS101 (Dr. Kavya Rao)"), [["o-itp", "t-meera", "", 0], ["o-itp", "pending:Dr. Kavya Rao", "Dr. Kavya Rao", 0]]);
  // Words that may not be a name, a subject with two teachers and none named, and an unknown subject still ask.
  assert.deepEqual(read("Introduction to Programming (Extra Class)", "Calculus", "Pottery (Rohan Roy)"), [["o-itp", "", "Extra Class", 1], ["o-calc", "", "", 1], ["", "", "", 2]]);
  // The file names a subject's teacher once: its other cells follow.
  assert.deepEqual(read("Technical English (Meera Iyer)", "24EN101"), [["o-new", "t-meera", "", 0], ["o-new", "t-meera", "", 0]]);
});

test("cell text: batches, initials and times", () => {
  assert.deepEqual(cellEntries("PE Lab (B2)/ SS & DSP Lab (B1) (LM,HKS/GKM,SK)"), [
    { text: "PE Lab", batch: "B2", hints: ["LM", "HKS"] }, { text: "SS & DSP Lab", batch: "B1", hints: ["GKM", "SK"] }]);
  assert.deepEqual(cellEntries("BEE501"), [{ text: "BEE501", batch: null, hints: [] }]);
  assert.deepEqual(cellEntries("Batch 1: DE Lab / Batch 2: PE Lab").map(e => [e.text, e.batch]), [["DE Lab", "B1"], ["PE Lab", "B2"]]);
  assert.deepEqual(headerTimes("9:00am - 09:55am"), ["09:00", "09:55"]);
  assert.deepEqual(headerTimes("01:45 pm - 02:40 pm"), ["13:45", "14:40"]);
  assert.deepEqual(headerTimes("1.00 - 1.45"), ["13:00", "13:45"], "college hours: 1:00 without am/pm is afternoon");
  assert.equal(headerTimes("Period 1"), null);
});

test("the sample sheet reads back as it was filled in", () => {
  const sheet = writeXlsx([{ name: "Timetable", rows: [
    ["Day", "P1 9:00am - 9:55am", "P2 9:55am - 10:50am", "Short break 10:50am - 11:05am", "P3 11:05am - 12:00pm"],
    ["Monday", "BEE501", "", "Short break", "Power Electronics"], ["Tuesday", "", "BEE501", "Short break", ""],
    [], ["Course Code", "Course Title", "Faculty Name"], ["BEE501", "Management", "Swaroop N S"]], bold: [0, 4],
    lists: [{ range: "B2:E7", source: "$A$6:$A$6" }] }]);
  const draft = ok(readDraft(readXlsx(sheet), ctx, "sample.xlsx"));
  assert.deepEqual(sig(draft), ["1.0x1:o-mgmt/t-swaroop/", "1.2x1:o-pe/t-lokesh/", "2.1x1:o-mgmt/t-swaroop/"]);
  assert.equal(draft.filePeriods, null, "the sample uses the college's own times");
});

test("file types: old Office files, unknown files, scanned PDFs and photos get a plain answer", async () => {
  await assert.rejects(readTimetableTables(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]), "old.xls"), /old Excel or Word file/);
  await assert.rejects(readTimetableTables(new Uint8Array([1, 2, 3, 4]), "x.bin"), /can't be read/);
  await assert.rejects(readTimetableTables(new Uint8Array(0), "x.csv"), /empty/);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
  await assert.rejects(readTimetableTables(jpeg, "photo.jpg", { env: {} }), /Photos and scanned pages can't be read yet/);
  // A PDF with no text (a scanned page) says so.
  const blank = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");
  await assert.rejects(readTimetableTables(new Uint8Array(blank), "scan.pdf"), /scanned picture/);
});

test("photo reader: off without its settings; with them, the copy it returns goes through the same strict matching", async () => {
  assert.equal(photoReaderOn({}), false);
  assert.equal(photoReaderOn({ TIMETABLE_PHOTO_READER: "gemini", GEMINI_API_KEY: "k" }), false, "no model set");
  const env = { TIMETABLE_PHOTO_READER: "gemini", GEMINI_API_KEY: "test-key", TIMETABLE_PHOTO_MODEL: "gemini-test" };
  const sent: { url: string; body: { contents: { parts: { inlineData?: { mimeType: string } }[] }[] }; key: string | null }[] = [];
  const copy = { tables: [{ title: "Room No : 217", rows: [
    [{ text: "DAY", span: 1 }, { text: "9:00am - 09:55am", span: 1 }, { text: "09:55am - 10:50am", span: 1 }],
    [{ text: "MON", span: 1 }, { text: "BEE501", span: 1 }, { text: "?", span: 1 }],
    [{ text: "TUE", span: 1 }, { text: "BEE503", span: 2 }, { text: "", span: 0 }]] }] };
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)), key: new Headers(init.headers).get("x-goog-api-key") });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(copy) }] } }] }), { status: 200 });
  }) as typeof globalThis.fetch;
  const tables = await readPhoto(new Uint8Array([0xff, 0xd8, 1]), "image/jpeg", { fetch, env });
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /models\/gemini-test:generateContent$/);
  assert.equal(sent[0].key, "test-key");
  assert.equal(sent[0].body.contents[0].parts[0].inlineData?.mimeType, "image/jpeg");
  const draft = ok(readDraft(tables, ctx, "photo.jpg"));
  assert.equal(draft.room, "217");
  assert.deepEqual(draft.cells.map(c => [c.day, c.slot, c.span, c.entries[0].text, c.entries[0].subject]),
    [[1, 0, 1, "BEE501", "o-mgmt"], [1, 1, 1, "?", ""], [2, 0, 2, "BEE503", ""]], "an unreadable cell stays as ? for the person to check");
  const busy = (async () => new Response("{}", { status: 429 })) as unknown as typeof globalThis.fetch;
  await assert.rejects(readPhoto(new Uint8Array([1]), "image/png", { fetch: busy, env }), /busy/);
  const junk = (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "not json" }] } }] }), { status: 200 })) as unknown as typeof globalThis.fetch;
  await assert.rejects(readPhoto(new Uint8Array([1]), "image/png", { fetch: junk, env }), /incomplete/);
});
