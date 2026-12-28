import { readFileSync } from "node:fs";
import { understand } from "../lib/ask/understand";
import type { Role } from "../lib/scope";

// Scores a file of people's questions: npx tsx tests/ask-people-score.ts tests/ask-people-work.json
// `accept` lists every first choice that serves the question; "unsure" is right when College OS can't know. `slots` are the subject, day and time
// the answer must be about. Sure with another first choice, or with another subject, day or time, is WRONG: the figure to keep at zero.
export type Question = { role: Role; words: string; accept: string[]; slots?: { subject?: string; date?: string; at?: string; after?: string } };
export const firstYear = ["Mathematics I for Electrical Stream", "Applied Physics", "Elements of Electrical Engineering", "Introduction to Electronics", "Programming in C", "Innovation and Design Thinking"];
export const monday = "2026-12-28";
export const load = (file: string | URL) => JSON.parse(readFileSync(file, "utf8")) as Question[];

export function score(questions: Question[]) {
  const right: string[] = [], among: string[] = [], unsure: string[] = [], wrong: string[] = [];
  for (const q of questions) {
    const u = understand(q.words, { role: q.role, today: monday, subjects: firstYear }), [first] = u.choices, d = first?.details, s = q.slots;
    const slotsRight = !s || !first || (!s.subject || d.subjects?.join() === s.subject) && (!s.date || (d.from ?? d.date) === s.date) && (!s.at || d.at === s.at) && (!s.after || d.after === s.after);
    const line = `${q.role}: ${q.words} -> ${u.sure ? "SURE " : ""}${u.choices.map(c => c.key).join(" ")}${s ? ` ${JSON.stringify(d)}` : ""}`;
    if (u.sure ? q.accept.includes(first.key) && slotsRight : q.accept[0] === "unsure" || q.accept.includes("unsure") && !u.choices.some(c => q.accept.includes(c.key))) right.push(line);
    else if (u.sure) wrong.push(line);
    else if (first && q.accept.includes(first.key) && slotsRight) { right.push(line); unsure.push(line); }  // the right thing first, but asked back
    else if (u.choices.some(c => q.accept.includes(c.key))) among.push(line);
    else unsure.push(line);
  }
  const askedBack = questions.length - right.length - among.length - wrong.length;
  return { total: questions.length, first: right.length, three: right.length + among.length, unsure: askedBack, wrong, among, missed: unsure.filter(x => !right.includes(x)), notSure: unsure.filter(x => right.includes(x)) };
}
export const summary = (r: ReturnType<typeof score>) => `${r.first} of ${r.total} first (${r.notSure.length} of them asked back), ${r.three} in the top three, ${r.unsure} not understood and said so, ${r.wrong.length} wrong`;

if (process.argv[1]?.endsWith("ask-people-score.ts")) {
  const r = score(load(process.argv[2])); console.log(summary(r));
  if (process.argv[3] !== "quiet") for (const k of ["wrong", "among", "missed", "notSure"] as const) console.log(`\n${k}\n${r[k].join("\n")}`);
}
