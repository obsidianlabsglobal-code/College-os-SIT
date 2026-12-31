import { help } from "../guide-content";
import type { Role } from "../scope";
import type { Answer } from "./answers";

// "How do I …": the steps, in the words of the Help page where it has them, and one press to the page. Something that opens as a filled form
// (leave, a letter, a repair) is not here: its form is a shorter answer than any steps. Whatever is not listed is asked back, never made up.
export type Guide = { id: string; roles: readonly Role[]; /** Meanings (./words.ts): one group must all be said. */ when: readonly (readonly string[])[]; /** Or words that no meaning stands for. */ text?: RegExp; title: string; path: string; label: string; steps: readonly string[]; note?: string };
const steps = (role: Role, title: string) => help[role].find(s => s.title === title)!.steps;
const both: Role[] = ["student", "faculty"], signedIn: Role[] = ["student", "faculty", "hod", "admin", "principal", "transport"];

export const guides: readonly Guide[] = [
  { id: "submit", roles: ["student"], when: [["ASSIGNMENT"], ["SUBMIT"], ["RECORDBOOK", "SUBMIT"]], title: "Send an assignment", path: "/assignments", label: "Open Assignments", steps: steps("student", "Send an assignment") },
  { id: "bus-stop", roles: both, when: [["BUS", "CHANGE"], ["STOP", "CHANGE"], ["BUS", "ADD"], ["BUS", "JOIN"]], title: "Choose or change your bus stop", path: "/transport", label: "Open My bus", steps: ["Open My bus in the menu.", "Choose Change bus or stop.", "Choose your bus and stop, then press Save bus and stop."] },
  { id: "phone-alerts", roles: signedIn, when: [], text: /\b(?:notifications?|alerts?)\b.*\b(?:phone|mobile)\b|\b(?:phone|mobile) (?:notifications?|alerts?)\b|\b(?:turn on|switch on|enable|get|start) (?:\w+ )?(?:notifications?|alerts?)\b/, title: "Get alerts on your phone", path: "/settings#phone-alerts", label: "Open Settings", steps: ["Open Settings on your phone.", "Under Phone alerts, press Turn on alerts on this phone.", "Say yes when the phone asks."], note: "On an iPhone, add the app to the home screen first." },
  { id: "password", roles: signedIn, when: [], text: /\bpass ?word\b/, title: "Set or change your password", path: "/settings#password-title", label: "Open Settings", steps: ["Open Settings, then Password.", "If you have a password, type the present one and the new one twice, and press Change password.", "If you have none, press Email me a code, then type the code and a new password."], note: "Forgot it? You can always sign in with an email code." },
  { id: "join-club", roles: both, when: [["CLUB"]], title: "Join a club", path: "/clubverse#community-directory", label: "Open CLUBVERSE", steps: ["Open CLUBVERSE and choose a club under Explore communities.", "Press Join club, or ask to join where the club decides who comes in."] },
  { id: "renew", roles: ["student", "faculty", "hod"], when: [["RENEW"], ["BOOK", "RENEW"], ["LIBRARY", "RENEW"]], title: "Renew a library book", path: "/facilities#loans-title", label: "Open your loans", steps: ["Open Rooms, labs and library, then your loans.", "Press Renew for 14 days beside the book."], note: "It shows only while the book can be renewed: once, and while nobody waits for it." },
  { id: "pay-fees", roles: ["student"], when: [["FEES"]], title: "Pay your fees", path: "/finance", label: "Open Your fees", steps: ["Pay through the college's own fee system. Money is never taken here.", "Open Finance to see what is recorded as due and paid."], note: "A payment shows after the office has matched it." },
  { id: "take-attendance", roles: ["faculty"], when: [["CORRECTION", "ATTENDANCE"], ["CHANGE", "ATTENDANCE"], ["WRONG", "ATTENDANCE"], ["GRADE", "ATTENDANCE"]], title: "Correct attendance you have taken", path: "/attendance", label: "Open Take attendance", steps: steps("faculty", "Take attendance").slice(-1) },
  { id: "marks", roles: ["faculty"], when: [["MARKS"], ["IA"]], title: "Enter and publish internal marks", path: "/marks", label: "Open Internal marks", steps: ["Open Internal marks and choose the class and the test.", "Type the marks, then press Save marks. Only teachers see them now.", "Press Publish to students when they are right."] },
  { id: "assignment", roles: ["faculty"], when: [["ASSIGNMENT"]], title: "Make and publish an assignment", path: "/overview#create-assignment", label: "Open Create assignment", steps: steps("faculty", "Make and publish an assignment") },
  { id: "grade", roles: ["faculty"], when: [["GRADE"], ["FEEDBACK"]], title: "Mark work and publish feedback", path: "/grading", label: "Open Check work", steps: steps("faculty", "Mark work and publish feedback") },
  { id: "approve-students", roles: ["faculty"], when: [["APPROVE", "STUDENT"], ["JOIN", "STUDENT"], ["ADD", "STUDENT"]], title: "Approve new students", path: "/approvals/students", label: "Open Student approvals", steps: steps("faculty", "Approve new students") },
  { id: "approve-students", roles: ["hod"], when: [["APPROVE", "STUDENT"], ["JOIN", "STUDENT"]], title: "Approve new students", path: "/approvals/students", label: "Open Student approvals", steps: steps("hod", "Approve new students") },
  { id: "semester", roles: ["hod", "admin"], when: [], text: /\b(?:next|new) (?:sem|semester)\b/, title: "Move a class to the next semester", path: "/admin/semester", label: "Open Next semester", steps: steps("hod", "Move a class to the next semester") },
  { id: "notice", roles: ["admin"], when: [["NOTICE"]], title: "Publish a notice", path: "/notices#create-title", label: "Open Notices", steps: steps("admin", "Publish a notice") },
];

/** "How to", in the languages people mix: never "how much", "how many" or "how is my attendance". */
export const asksHow = /\bhow (?:to|do|can|should|shall|does|would) (?!i pass|much|many|i stand)|^how (?:submit|join|change|renew|pay)|\b(?:kaise|kaisa|hege|hegey|hege|process|procedure|steps?) \w|\b(?:kaise|hege|steps|procedure|process|how to)$|\bway to\b/;

/** The guide whose meanings were all said, the one with the most of them first. */
export function guideFor(role: Role, text: string, has: (meaning: string) => boolean) {
  return guides.filter(g => g.roles.includes(role)).flatMap(g => [...g.when.filter(all => all.every(has)).map(said => ({ guide: g, n: said.length, uses: g.when.flat() })), ...(g.text?.test(text) ? [{ guide: g, n: 3, uses: ["*"] }] : [])]).sort((a, b) => b.n - a.n)[0];
}

export function howToAnswer(id: string, role: Role): Answer | null {
  const g = guides.find(x => x.id === id && x.roles.includes(role));
  return g ? { title: g.title, summary: g.steps[0], items: g.steps.slice(1).map((detail, i) => ({ title: `Step ${i + 2}`, detail })), source: "Help", notes: g.note ? [g.note] : [], link: { label: g.label, path: g.path } } : null;
}
