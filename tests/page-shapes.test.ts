// covers: SA-001, SA-015, AD-013, SA-009
import "../scripts/environment";
import "./support/css-names";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { MyBusView } from "../app/experience/rider-charts";
import { academicSnapshot } from "../lib/academic-snapshot";
import { timetable } from "../lib/academic-day";
import { collegeDay } from "../lib/time-format";
import { db } from "../lib/db";
import { exams } from "../lib/exams";
import type { Scope } from "../lib/scope";
import { fullDay, longCollege } from "./support/full-day";

const drawn = import("./support/day-line"), ticket = import("../app/exams/ticket"), rider = import("../app/experience/rider-charts"), fees = import("../app/finance/fees");
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
let student: Scope;
const timezone = "Asia/Kolkata";
before(async () => { const day = await fullDay(); student = { institution: day.institution, account: day.student, role: "student" }; });
after(() => db.end());

test("the made-up full day has what the pictures and checks need of it", async () => {
  const now = new Date(), [classes, snapshot, sittings] = await Promise.all([timetable(student, collegeDay(now), 1), academicSnapshot(student, timezone, now), exams(student)]);
  assert.equal(classes.length, 6);
  assert.ok(longCollege.length > 60 && classes.some(c => c.course.length > 55) && classes.every(c => c.teacher.length > 40));
  assert.equal(snapshot!.subjects.filter(s => s.plan?.counted).length, 6);
  assert.equal(sittings.length, 1);
});

test("a student's fees say what is left, by when and what was paid, in the words and dates of the rest of the app", async () => {
  const text = words(renderToStaticMarkup(await (await fees).StudentFees({ actor: student }) as ReactElement));
  assert.match(text, /Left to pay ₹26,000 ₹18,000 of it by \w{3}, \d{1,2} \w{3,4} \d{4}/);
  assert.match(text, /₹20,000 paid of ₹46,000/);
  assert.match(text, /What you paid .*reference FICT-PAY-1/);
  assert.doesNotMatch(text, /reconcil|\d{4}-\d{2}-\d{2}|NEXUS|matched/i);
});

test("the next exam is a ticket with the days to go, the day, the time and the place", async () => {
  const { ExamTicket } = await ticket;
  const at = (iso: string) => new Date(iso), exam = { id: "x", course: "Physics", title: "Second test", start: at("2027-01-14T05:00:00Z"), finish: at("2027-01-14T06:30:00Z") };
  const draw = (now: string) => words(renderToStaticMarkup(createElement(ExamTicket, { exam, timezone, now: at(now), place: "Hall 2", seat: "row 3, seat 4" })));
  assert.match(draw("2027-01-05T10:00:00Z"), /9 days to go Next exam Physics Second test Thursday,? 14 January 10:30.?AM to 12:00.?PM Hall 2 · row 3, seat 4/i);
  assert.match(draw("2027-01-13T10:00:00Z"), /1 day to go/);
  assert.match(draw("2027-01-14T03:00:00Z"), /Today 10:30/);
  assert.match(draw("2027-01-14T05:30:00Z"), /Now going on/);
});

test("My bus has one drawing, and its largest words are the time", async () => {
  const { MyBusHero } = await rider;
  const stops = ["Depot", "Fern Square", "Lake Road", "Campus"].map((label, i) => ({ id: label, label, pickup: i === 1, passed: false }));
  const view: MyBusView = { route: "Cedar line", direction: "inbound", vehicle: "Bus 1", simulated: false, stop: "Fern Square", day: "Tomorrow", window: { kind: "scheduled", from: "2027-01-05T07:25:00+05:30", to: null }, eta: null,
    freshness: { tone: "plan", text: "Planned time", at: null }, step: 0, tone: "calm", stops, busAfter: null, seats: null, alert: null, action: { label: "See full route", href: "#route" } };
  const html = renderToStaticMarkup(createElement(MyBusHero, { view }));
  assert.equal(html.match(/role="img"/g)?.length, 1);
  assert.equal(html.match(/<ol/g), null, "no second line of steps");
  assert.match(html, /<strong>7:25.?AM<\/strong>/);
  assert.match(html, /--mine:33\.33%/);
  assert.match(renderToStaticMarkup(createElement(MyBusHero, { view: { ...view, step: 1, busAfter: 0 } })), /On the way/);
  const css = readFileSync("app/experience/rider-charts.module.css", "utf8");
  assert.match(css, /\.eta strong \{ font: 700 var\(--text-hero\)/);
  assert.doesNotMatch(css.match(/\.line \{[^}]*\}/)![0], /max-inline-size/, "the drawing is as wide as its card");
});

test("a day is a line with free time between its classes", async () => {
  const html = renderToStaticMarkup((await drawn).smallDay());
  assert.match(html, /data-line="true"/); assert.match(html, /--long:2/); assert.match(html, /data-hue="sky"/);
});

test("the timetable page shows a class once: a line for a day, a grid or a list for a week", () => {
  const page = readFileSync("app/timetable/page.tsx", "utf8");
  assert.match(page, /const grid = days === 7 &&/);
  assert.match(page, /\{grid && <div className="only-laptop"><DayCalendar/);
  assert.match(page, /className=\{grid \? "only-phone" : undefined\}/);
  assert.match(page, /nextElsewhere = upcoming && !sessions\.some/);
});

test("a class in the laptop's week says its short name, when it begins and where, each as a whole line", async () => {
  const { DayCalendar } = await import("../app/experience/teaching-charts"), full = "Programming Fundamentals and Computational Thinking Laboratory", at = (clock: string) => new Date(`2027-01-04T${clock}:00+05:30`);
  const html = renderToStaticMarkup(createElement(DayCalendar, { days: ["2027-01-04"], timezone, label: "Week", entries: [{ id: "a", title: full, short: "Programming Fundamentals Lab", lines: ["Lecture hall 204"], start: at("09:05"), finish: at("10:55"),
    kind: "lab", cancelled: false, clash: false, href: "#a", who: "Dr. Venkataramana Fictional" }] })), block = html.match(/<a [^>]*class="block"[\s\S]*?<\/a>/)![0];
  assert.equal(words(block.replace(/<span class="sr-only">.*?<\/span>/g, "")).trim(), "Programming Fundamentals Lab 9:05 AM Lecture hall 204");
  assert.ok(block.includes(`<span class="sr-only">${full}</span>`) && /title="[^"]*9:05 AM to 10:55 AM[^"]*Venkataramana/.test(block), "the rest is one look away");
  const css = readFileSync("app/experience/teaching-charts.module.css", "utf8"), rule = css.match(/\n\.block \{([^}]*)\}/)![1] + css.match(/\n\.block strong \{([^}]*)\}/)![1] + css.match(/\n\.block small \{([^}]*)\}/)![1];
  assert.match(rule, /flex-flow: column wrap/);
  assert.doesNotMatch(rule, /ellipsis|nowrap/);
  const draw = (minutes: number, lines: string[]) => renderToStaticMarkup(createElement(DayCalendar, { days: ["2027-01-04"], timezone, label: "Week", entries: [{ id: "a", title: full, short: "Programming Fundamentals Lab", lines, start: at("09:00"),
    finish: new Date(+at("09:00") + minutes * 60_000), kind: "lab", cancelled: false, clash: false, href: "#a" }] })).replace(/title="[^"]*"/, "");
  assert.doesNotMatch(draw(55, ["Room 1"]), /Room 1/, "a name of three lines and the time fill an hour");
  assert.match(draw(110, ["Section D", "Room 1"]), /Section D<[\s\S]*Room 1</);
});
test("the timetable page offers the week once, and no core page speaks of the system or of authority", () => {
  const page = readFileSync("app/timetable/page.tsx", "utf8");
  assert.doesNotMatch(page, /"My week"|Present marks divided/);
  assert.doesNotMatch(readFileSync("app/transport/passes.tsx", "utf8"), /pass in NEXUS/);
  assert.doesNotMatch(readFileSync("app/timetable/attendance-group-copy.tsx", "utf8"), /authorized/);
});
test("a part of a section has the next heading level: rooms, a mentee's figures, a class of the department", async () => {
  const { CampusTwin, EvidenceCard } = await import("../app/experience/campus3-charts");
  const html = renderToStaticMarkup(createElement(CampusTwin, { title: "Rooms", rooms: [{ id: "r", name: "Room 1", location: "Block B", kind: "room", busy: null }] as never }))
    + renderToStaticMarkup(createElement(EvidenceCard, { name: "Asha", subjects: [{ key: "s", course: "Physics", scored: 8, max: 10, low: false }], weeks: [{ week: "2027-01-04", present: 3, recorded: 4 }] }));
  assert.deepEqual([...html.matchAll(/<h(\d)/g)].map(m => m[1]), ["3", "3", "3"]);
  assert.doesNotMatch(readFileSync("app/leadership/boards.tsx", "utf8"), /<h4/);
});

test("on a laptop the card of a day in figures is never held open: beside two lines or more, or as wide as the page above one", () => {
  const css = readFileSync("app/home/home.module.css", "utf8"), rules = css.match(/\.top\[data-figures\][^{]*\{[^}]*\}/g)!;
  assert.ok(rules.length >= 6);
  assert.ok(rules.every(rule => !/min-height/.test(rule)), "its height is that of its words and figures, or of the list beside it");
  const lone = rules.filter(rule => rule.includes(":not(:has(.list > :nth-child(2)))"));
  assert.match(lone[0], /grid-template-columns: minmax\(0, 1fr\);/, "with one line or none, one column");
  assert.match(lone.at(-1)!, /> :last-child \{ grid-column: 2; grid-row: 1 \/ span 2; \}/, "and the figures beside the words");
});
