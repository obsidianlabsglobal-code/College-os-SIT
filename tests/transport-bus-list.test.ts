// Bus list sheet (11 Dec): the college's own route sheet of buses, riders and pickup times, read without map positions.
// Every name and number here is invented.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeLive, nameKey, parseBusSheet, phoneDigits, pickLinks, railPosition, railSummary, renamedStops, stopKey, twelveHour, twelveHourAt,
  type RailStop } from "../lib/transport/bus-list-sheet";

const head = "route\tarea\tdriver\tdriver_phone\tincharge\tincharge_phone\tno\tname\tpickup\tyear\ttime";
const row = (...cells: string[]) => cells.join("\t");
const sheet = [head,
  row("Route-9", "Lake gate", "Tavin Orrow", "90000 11111", "Prof. Ilsa Venn", "+91 90000 22222", "1", "Pella Quin", "Lake Gate", "1st year", "7.45 AM"),
  row("Route-9", "", "", "", "", "", "2", "Mr. Joss Arden", "lake gate.", "2nd year", "7:50 AM"),
  row("Route-9", "", "", "", "", "", "3", "Dr. Rin Calloway", "Old Mill Cross", "Faculty", "8:05 AM"),
  row("Route-9", "", "", "", "", "", "5", "Sefa Morrow", "Tank Bund", "3rd year", "8.00 AM"),
  row("Route-9", "", "", "", "", "", "6", "Sefa Morrow", "Tank Bund", "3rd year", "8.00 AM"),
  row("Route-9", "", "", "", "", "", "7", "someone@example.invalid", "Tank Bund", "1st year", "8.00 AM"),
  row("Route-9", "", "", "", "", "", "8", "", "Tank Bund", "1st year", "8.00 AM"),
  row("Hill Line", "Hill Line", "", "", "Ms Oda Fenn", "9000033333", "1", "Kip Lorne", "Ridge Stop", "1st year", "8:15 AM"),
  row("Hill Line", "", "", "", "", "", "2", "Pella Quin", "Ridge Stop", "2nd year", "8:15 AM"),
  row("hill line", "", "", "", "", "", "3", "Vale Ostrin", "Upper Ridge", "1st year", "8.20 am"),
].join("\n");

test("groups rows by route, keeps route details from the first row that has them, and reads phones as digits", () => {
  const s = parseBusSheet(sheet);
  assert.deepEqual(s.problems, []);
  assert.equal(s.buses.length, 2);
  const [nine, hill] = s.buses;
  assert.equal(nine.code, "Route-9");
  assert.equal(nine.area, "Lake gate");
  assert.equal(nine.driverName, "Tavin Orrow");
  assert.equal(nine.driverPhone, "9000011111");
  assert.equal(nine.inchargeName, "Prof. Ilsa Venn");
  assert.equal(nine.inchargePhone, "919000022222");
  // "hill line" and "Hill Line" are one route; with no area column value the area is the code.
  assert.equal(hill.code, "Hill Line");
  assert.equal(hill.riders.length, 3);
  assert.equal(hill.driverName, null);
  assert.equal(phoneDigits("12 34"), null);
});

test("pickup points are distinct in first-appearance order, matched without case, spaces or punctuation", () => {
  const [nine, hill] = parseBusSheet(sheet).buses;
  assert.deepEqual(nine.stops.map(s => s.label), ["Lake Gate", "Old Mill Cross", "Tank Bund"]);
  assert.equal(nine.riders[1].stop, 0, "“lake gate.” is the Lake Gate stop");
  // A stop's time is its first row's time; 7.45 AM and 7:50 AM both read.
  assert.deepEqual(nine.stops.map(s => s.time), [7 * 60 + 45, 8 * 60 + 5, 8 * 60]);
  assert.deepEqual(hill.stops.map(s => s.time), [8 * 60 + 15, 8 * 60 + 20]);
  assert.equal(stopKey("N.R. Square"), stopKey("nr  square"));
});

test("a later stop listed earlier than the one before it keeps its time and is noted", () => {
  const s = parseBusSheet(sheet);
  const nine = s.buses[0];
  assert.equal(nine.stops[2].time, 8 * 60, "kept as written");
  assert.ok(s.odd.some(o => o.code === "Route-9" && /Tank Bund is listed at 8:00 AM, earlier than the stop before it \(8:05 AM\)/.test(o.text)));
});

test("exact repeats are skipped and reported; odd rows are listed plainly", () => {
  const s = parseBusSheet(sheet);
  const nine = s.buses[0];
  assert.equal(s.duplicates, 1);
  assert.equal(nine.riders.filter(r => r.name === "Sefa Morrow").length, 1);
  const texts = s.odd.map(o => o.text).join("\n");
  assert.match(texts, /row 6 repeats Sefa Morrow/);
  assert.match(texts, /row 7 has an email address in place of a name/);
  assert.match(texts, /row 8 \(no\. 8\) has no name/);
  assert.match(texts, /Route-9: list number 4 is missing/);
  assert.match(texts, /Hill Line has no driver name/);
  assert.match(texts, /Pella Quin is listed on 2 routes: Route-9, Hill Line/);
  // The rider with an email address stays on the list, flagged; the row with no name adds no rider.
  assert.equal(nine.riders.find(r => r.email)?.name, "someone@example.invalid");
  assert.equal(nine.riders.length, 5);
  // Each bus keeps its own notes, including people it shares with another route.
  assert.ok(s.buses[1].notes.some(n => /Pella Quin is listed on 2 routes/.test(n)));
});

test("year Faculty marks a teacher; names normalize without titles, dots or extra spaces", () => {
  const nine = parseBusSheet(sheet).buses[0];
  assert.equal(nine.riders.find(r => r.name === "Dr. Rin Calloway")?.kind, "faculty");
  assert.equal(nine.riders.find(r => r.name === "Pella Quin")?.kind, "student");
  assert.equal(nameKey("Mr. Joss  Arden"), "joss arden");
  assert.equal(nameKey("Dr.Rin Calloway"), "rin calloway");
  assert.equal(nameKey("Drew Pallin"), "drew pallin", "a name that starts with Dr is not a title");
  assert.equal(nameKey("A.B. Corr"), "ab corr");
});

test("links a student only when one account matches and the name is on the sheet once", () => {
  const s = parseBusSheet(sheet);
  const links = pickLinks(s, [
    { id: "acct-joss", name: "Joss Arden" },
    { id: "acct-pella", name: "Pella Quin" }, // on two routes in the sheet: never linked
    { id: "acct-vale-1", name: "Vale Ostrin" }, { id: "acct-vale-2", name: "vale  ostrin" }, // two accounts: never linked
    { id: "acct-rin", name: "Rin Calloway" }, // faculty row: never auto-linked
    { id: "acct-kip", name: "Kip Lorne" },
  ]);
  const linked = [...links.entries()].map(([k, id]) => {
    const [b, r] = k.split(":").map(Number);
    return `${s.buses[b].riders[r].name}=${id}`;
  }).sort();
  assert.deepEqual(linked, ["Kip Lorne=acct-kip", "Mr. Joss Arden=acct-joss"]);
});

test("a sheet without the needed columns or rows explains what is missing", () => {
  assert.match(parseBusSheet("").problems[0], /empty/);
  assert.match(parseBusSheet("route,name\nR1,Ada").problems[0], /Missing: pickup/);
  assert.match(parseBusSheet("Route,Name,Pickup Point").problems[0], /at least one rider row/);
  const csv = parseBusSheet("Bus No,Student Name,Pickup Point,Time\nR1,\"Ena, Lowe\",North Gate,7:30 am");
  assert.equal(csv.buses[0].riders[0].name, "Ena, Lowe");
  assert.equal(csv.buses[0].stops[0].time, 450);
});

test("times read in 12-hour style and the stop rail says where the bus is", () => {
  assert.equal(twelveHour(7 * 60 + 45), "7:45 AM");
  assert.equal(twelveHour(12 * 60 + 5), "12:05 PM");
  assert.equal(twelveHour(5), "12:05 AM");
  assert.equal(twelveHourAt("2026-12-11T02:22:00Z"), "7:52 AM");
  const now = new Date("2026-12-11T02:20:00Z");
  const stops: RailStop[] = [
    { id: "a", label: "Lake Gate", planned: 465, expected: null, passed: true },
    { id: "b", label: "Old Mill Cross", planned: 485, expected: "2026-12-11T02:26:00Z", passed: false },
    { id: "c", label: "Tank Bund", planned: 480, expected: "2026-12-11T02:31:00Z", passed: false },
  ];
  assert.equal(railPosition(stops), 0);
  assert.equal(railSummary(stops, true, now), "Reached Lake Gate, next Old Mill Cross in 6 min");
  assert.equal(railSummary(stops, false, now), "Planned times. Live position shows when the driver starts the trip.");
  assert.equal(railSummary(stops.map(s => ({ ...s, passed: false })), true, now), "On the way to Lake Gate");
  // Live stops join the sheet's stops by name; a stop with no live match before a passed one counts as passed.
  const merged = mergeLive(stops.map(s => ({ ...s, passed: false, expected: null })),
    [{ label: "Old Mill Cross", passed: true, expected: null }, { label: "TANK BUND", passed: false, expected: "2026-12-11T02:31:00Z" }]);
  assert.deepEqual(merged.map(s => s.passed), [true, true, false]);
  assert.equal(merged[2].expected, "2026-12-11T02:31:00Z");
});

test("a stop only written differently is told apart from a stop removed and another added", () => {
  const stops = (...list: [string, number | null][]) => list.map(([label, time]) => ({ label, time }));
  const pairs = (old: ReturnType<typeof stops>, next: ReturnType<typeof stops>) =>
    renamedStops(old, next, next.map(x => old.findIndex(o => stopKey(o.label) === stopKey(x.label)))).map(([n, o]) => `${old[o]!.label} > ${next[n]!.label}`);
  const old = stops(["Gate", 450], ["Paper Mill", 460], ["Old Market", 470], ["College", 490]);
  assert.deepEqual(pairs(old, stops(["Gate", 450], ["Pepper Mill", 463], ["Old Market School", 470], ["College", 490])), ["Paper Mill > Pepper Mill", "Old Market > Old Market School"],
    "look-alike names at any minute, a longer name at the same minute");
  assert.deepEqual(pairs(old, stops(["Gate", 450], ["Paper Mill", 460], ["Clock Tower", 470], ["College", 490])), [], "another name is another stop, even at that minute");
  assert.deepEqual(pairs(old, stops(["Old Markett", 445], ["Gate", 450], ["Paper Mill", 460], ["College", 490])), [], "and so is a look-alike elsewhere on the way");
  assert.deepEqual(pairs(stops(["Gate", null], ["Old Market", null]), stops(["Gate", null], ["Old Market School", null])), [], "no times, no guess");
  assert.deepEqual(pairs(old, old.slice(0, 2)), []);
});
