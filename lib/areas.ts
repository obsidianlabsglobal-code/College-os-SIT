import type { PagePath } from "./workspace-menu";

// One colour for each part of college life, the same everywhere: the page's header, its place in the menu, its icon in lists. The colours are in
// app/tokens.css under [data-area]. Colour never speaks alone: an icon and a word are always beside it.
export type Area = "today" | "classes" | "attendance" | "marks" | "exams" | "bus" | "money" | "notices" | "clubs" | "help" | "college";

const pages: Record<Exclude<Area, "college">, readonly string[]> = {
  today: ["/", "/overview"],
  classes: ["/timetable", "/materials", "/assignments", "/calendar", "/learning", "/groups", "/catalog", "/subjects", "/courses", "/feedback", "/outcomes", "/questions", "/aura", "/admin/semester"],
  attendance: ["/academics", "/attendance", "/attendance-exceptions", "/leave"],
  marks: ["/marks", "/results", "/history", "/grading", "/activity-points", "/indicators", "/certificates"],
  exams: ["/exams", "/eligibility"],
  bus: ["/transport"],
  money: ["/fees", "/finance", "/scholarships", "/budgets", "/procurement"],
  notices: ["/notices", "/notifications", "/letters", "/automation", "/meetings"],
  clubs: ["/clubverse", "/sports", "/volunteering", "/careers", "/opportunities", "/internships", "/department-clubs", "/partnerships"],
  help: ["/help", "/support", "/requests", "/cases", "/mentoring"],
};
const byPage = new Map(Object.entries(pages).flatMap(([area, paths]) => paths.map(path => [path, area as Area] as const)));

/** The part of college life a page belongs to: its own address, else the nearest address above it. People, reports and settings are "college". */
export function areaOf(path: PagePath): Area {
  for (let at: string = path; at; at = at.slice(0, at.lastIndexOf("/"))) { const area = byPage.get(at); if (area) return area; }
  return path === "/" ? "today" : "college";
}

// Rose is left out: it is the colour of exams, and close to the red of a clash or a warning.
const hues = ["sky", "lavender", "gold", "fuchsia", "teal", "apricot", "cyan", "mint"] as const;
export type Hue = (typeof hues)[number];
/** A subject keeps one colour on every page and every day. It is worked out from the name alone, so nothing has to be stored. */
export function subjectHue(subject: string): Hue {
  let sum = 7;
  for (const letter of subject.trim().toLowerCase()) sum = (sum * 31 + letter.codePointAt(0)!) % 1_000_003;
  return hues[sum % hues.length];
}
