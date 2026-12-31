// covers: SA-001, FC-001
import "../scripts/environment";
import "./support/css-names";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { firstName } from "../lib/first-name";
import { shortItem, type HomeItem } from "../lib/home-prompts";
import { shortNames, shortSubject, shortWords } from "../lib/short-subject";

const long = "Programming Fundamentals and Computational Thinking Laboratory";

test("a person is greeted by their first name, whatever title or initials stand around it", () => {
  for (const [name, first] of [["Asha Sen", "Asha"], ["Asha", "Asha"], ["Dr. Venkataramana Fictional Rao", "Venkataramana"], ["Prof. Dr. K. Venkatesh Murthy", "Venkatesh"], ["Dr.Ravi Kumar", "Ravi"], ["Smt Lakshmi Devi", "Lakshmi"],
    ["Shri Dev Rao", "Dev"], ["mrs  Mira  Das ", "Mira"], ["K.R.Suresh Babu", "Suresh"], ["KR Suresh Babu", "Suresh"], ["Suresh K R", "Suresh"], ["Dr. Asha K.", "Asha"], ["RAVI KUMAR", "RAVI"], ["Dr. Asha Rao, Ph.D", "Asha"]]) assert.equal(firstName(name), first, name);
});
test("a name that does not show which word is the first name is said whole", () => {
  for (const name of ["Mrs. Sharma", "Dr. K. Suresh", "K. R. Suresh", "Sri Lakshmi Rao", "Md. Arif Khan", "Rao, Asha", "Dr.", ""]) assert.equal(firstName(name), name);
});

test("a long subject loses words at its end, never a part of a word, and a lab stays a lab", () => {
  for (const [course, short] of [["Communicative English", "Communicative English"], ["Physics for Electrical Engineering", "Physics"], ["Mathematics for Electrical Engineering Stream 1", "Mathematics"], [long, "Programming Fundamentals Lab"],
    ["Constitution of India, Professional Ethics and Human Rights", "Constitution of India"], ["Elements of Mechanical Engineering", "Elements of Mechanical"], ["Design and Analysis of Algorithms", "Design and Analysis"],
    ["Engineering Mathematics III for Electrical Science", "Engineering Mathematics III"], ["Analog Electronic Circuits Laboratory", "Analog Electronic Circuits Lab"], ["Laboratory of Fundamentals of Electrical Engineering", "Fundamentals of Electrical Lab"]]) {
    assert.equal(shortSubject(course), short);
    for (const word of short.replace(/ Lab$/, "").split(" ")) assert.ok(course.split(/[\s,]+/).includes(word), `${word} is a whole word of ${course}`);
  }
});
test("the college's own code stands for a long name only, and two subjects never get one name", () => {
  const short = shortNames([{ course: long, code: "PF24" }, { course: "Physics", code: "PH1" }, { course: "Mathematics for Electrical Engineering Stream 1" }, { course: "Mathematics for Electrical Engineering Stream 2", code: null }]);
  assert.deepEqual([short(long), short("Physics")], ["PF24", "Physics"]);
  for (const stream of [1, 2]) assert.equal(short(`Mathematics for Electrical Engineering Stream ${stream}`), `Mathematics for Electrical Engineering Stream ${stream}`);
  assert.equal(shortWords(`Attend the next 2 ${long} classes`, [long, "Physics", long]), "Attend the next 2 Programming Fundamentals Lab classes");
});

test("a line with a short name keeps the whole one for screen readers and the pointer; one without says it once", async () => {
  const { HomeList } = await import("../app/home/home-screen");
  const item: HomeItem = { key: "attendance:x", what: `Attend the next 2 ${long} classes`, why: "70.0% now, 75% needed", when: "", tone: "attention", at: null, href: "/academics" };
  const draw = (line: HomeItem) => renderToStaticMarkup(createElement(HomeList, { items: [shortItem(line, [long])] }));
  assert.ok(draw(item).includes(`<strong><span title="${item.what}"><span aria-hidden="true">Attend the next 2 Programming Fundamentals Lab classes</span><span class="sr-only">${item.what}</span></span></strong>`));
  assert.ok(draw({ ...item, what: "Lab 3 is due" }).includes("<strong>Lab 3 is due</strong>"));
});
test("the mark of what is needed is a dot on the ring, not a line beside the figure", async () => {
  const { ProgressRing } = await import("../app/experience/progress-ring"), html = renderToStaticMarkup(createElement(ProgressRing, { value: 5, total: 10, target: 75, label: "Physics attendance" }));
  assert.doesNotMatch(html, /<line/);
  assert.match(html, /<circle class="target" cx="50" cy="8" r="3" transform="rotate\(270 50 50\)"/);
});

test("My academics' list of what needs the student names long subjects short, with the whole name for those who listen or point", async () => {
  const { NeedsYou } = await import("../app/student/needs-you"), { formats } = await import("../lib/locale-format");
  const item = { key: "attendance:x", band: "attendance" as const, what: `${long} attendance`, why: "14 of 20 classes, below the 75% the exam needs", when: "Next class tomorrow", at: null, href: "/academics" };
  const html = renderToStaticMarkup(createElement(NeedsYou, { items: [item], fmt: formats("en", "Asia/Kolkata"), courses: [long, "Physics"] }));
  assert.ok(html.includes(`<span title="${long} attendance"><span aria-hidden="true">Programming Fundamentals Lab attendance</span><span class="sr-only">${long} attendance</span></span>`), html);
  assert.ok(html.includes(">14 of 20 classes, below the 75% the exam needs</p>"), "a line without a long name is left as it is");
});
