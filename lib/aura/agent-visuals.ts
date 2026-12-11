// Design Bible rows 315-321 and 345: turns an AURA agent's saved, cited text result into chart data. Read only and pure: it
// never queries, never changes what an agent computes or saves, and invents nothing. Every number, date and time below is read
// back out of the result text the agent already showed (its sections and items), so the chart and the text list always agree.
// A result whose text holds none of the figures a chart needs gives no chart, and the page keeps only the text list.

export type VisualItem = { title: string; detail: string };
export type VisualSection = { heading: string; items: readonly VisualItem[] };

export type BarRow = { label: string; value: number; max: number; note: string; target?: number; tone?: "ok" | "warn" | "low" };
export type Block = { day: string; start: number; end: number | null; label: string; tone: "class" | "work" | "free" | "clash" };
export type Visual =
  | { kind: "bars"; title: string; rows: BarRow[]; unit: string }
  | { kind: "stack"; title: string; keys: string[]; rows: { label: string; parts: number[] }[] }
  | { kind: "calendar"; title: string; days: string[]; blocks: Block[] }
  | { kind: "heat"; title: string; cells: { label: string; value: number; note: string }[] }
  | { kind: "matrix"; title: string; corner: string; columns: string[]; rows: { label: string; cells: (number | null)[] }[]; unit: string }
  | { kind: "rubric"; title: string; rows: { label: string; score: number | null; max: number }[] }
  | { kind: "split"; title: string; rows: BarRow[]; lines: string[] }
  | { kind: "graph"; title: string; start: string | null; finals: string[]; edges: { from: string; to: string }[] }
  | { kind: "gantt"; title: string; items: { id: string; title: string; due: string; done: boolean; overdue: boolean }[] }
  | { kind: "bracket"; title: string; rounds: { label: string; matches: { home: string; away: string; played: boolean }[]; rest?: string }[] }
  | { kind: "network"; title: string; hubLabel: string; nodes: { label: string; group: string; links: string[] }[] }
  | { kind: "compare"; title: string; series: [string, string]; rows: { label: string; a: number; b: number; max: number; unit: string }[] }
  | { kind: "tree"; title: string; root: string; branches: { label: string; weight: number; leaves: { label: string; value: number; max: number }[] }[] }
  | { kind: "route"; title: string; route: string; direction: string; stop: string; offset: number | null; departures: { time: number; label: string }[]; running: string | null }
  | { kind: "donut"; title: string; unit: [string, string]; parts: { label: string; count: number; tone: "ok" | "warn" | "low" }[] }
  | { kind: "tiles"; title: string; tiles: { label: string; value: number }[] };

// ---- Readers: each takes the plain text an agent wrote and returns the figure in it, or null. -------------------------

const number = (text: string) => Number(text.replace(/,/g, ""));
const NUM = String.raw`\d[\d,]*(?:\.\d+)?`;

/** "3 of 5", "12 out of 20", "4 of a 10" → { value, max }. */
export function ratio(text: string): { value: number; max: number } | null {
  const match = new RegExp(String.raw`(${NUM})\s+(?:of|out of)\s+(?:a\s+)?(${NUM})`).exec(text);
  return match ? { value: number(match[1]), max: number(match[2]) } : null;
}

/** "84%", "84.5 %" → 84. */
export function percent(text: string): number | null {
  const match = new RegExp(String.raw`(${NUM})\s?%`).exec(text);
  return match ? number(match[1]) : null;
}

/** The number written straight before one of the words, e.g. count("3 open tasks", "open task") → 3. */
export function count(text: string, words: string): number | null {
  const match = new RegExp(String.raw`(${NUM})\s+(?:${words})`, "i").exec(text);
  return match ? number(match[1]) : null;
}

/** Every clock time in the text as minutes after midnight: "10:30 am", "16:00", "4:00 PM". */
export function clocks(text: string): number[] {
  const found: number[] = [];
  for (const match of text.matchAll(/(?<![\d:])(\d{1,2}):(\d{2})(?:\s*([aApP])\.?\s?[mM]\.?)?(?![\d])/g)) {
    let hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59) continue;
    const half = match[3]?.toLowerCase();
    if (half === "p" && hour < 12) hour += 12;
    if (half === "a" && hour === 12) hour = 0;
    found.push(hour * 60 + minute);
  }
  return found;
}

// Short month names in every locale the app formats in (Settings > format), read from Intl so they match what agents wrote.
const monthNames = (() => {
  const names = new Map<string, number>();
  for (const locale of ["en-IN", "en-GB", "en-US", "kn-IN"])
    for (let month = 0; month < 12; month++)
      for (const style of ["short", "long"] as const)
        names.set(new Intl.DateTimeFormat(locale, { month: style, timeZone: "UTC" }).format(Date.UTC(2026, month, 15)).replace(/\.$/, "").toLowerCase(), month);
  return names;
})();
const monthPattern = [...monthNames.keys()].sort((a, b) => b.length - a.length).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
const iso = (year: number, month: number, day: number) =>
  day >= 1 && day <= 31 ? `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}` : null;

/** The first calendar date in the text as YYYY-MM-DD: "2026-12-11", "11 Dec 2026", "Dec 11, 2026" (and the Kannada form). */
export function isoDate(text: string): string | null {
  const plain = /(\d{4})-(\d{2})-(\d{2})/.exec(text);
  const dayFirst = new RegExp(String.raw`(?<!\d)(\d{1,2})[\s-]+(${monthPattern})\.?[\s-]+(\d{4})`, "i").exec(text);
  const monthFirst = new RegExp(String.raw`(${monthPattern})\.?\s+(\d{1,2}),?\s+(\d{4})`, "i").exec(text);
  const found = [
    plain && { at: plain.index, day: iso(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3])) },
    dayFirst && { at: dayFirst.index, day: iso(Number(dayFirst[3]), monthNames.get(dayFirst[2].toLowerCase())!, Number(dayFirst[1])) },
    monthFirst && { at: monthFirst.index, day: iso(Number(monthFirst[3]), monthNames.get(monthFirst[1].toLowerCase())!, Number(monthFirst[2])) },
  ].filter((entry): entry is { at: number; day: string | null } => !!entry && !!entry.day).sort((a, b) => a.at - b.at);
  return found[0]?.day ?? null;
}

/** "a, b and c" or "a, b" → ["a", "b", "c"]. */
const list = (text: string) => text.split(/,\s*|\s+and\s+/).map(part => part.trim()).filter(Boolean);
const head = (text: string) => text.split(" · ")[0].trim();
const clip = (text: string, length = 48) => text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;
const all = (item: VisualItem) => `${item.title} · ${item.detail}`;

// ---- Section lookups ---------------------------------------------------------------------------------------------------

type Find = string | RegExp;
const matches = (section: VisualSection, find: Find) => typeof find === "string" ? section.heading === find : find.test(section.heading);
const items = (sections: readonly VisualSection[], ...finds: Find[]) =>
  sections.filter(section => finds.some(find => matches(section, find))).flatMap(section => section.items);

const tone = (value: number, max: number, target?: number): BarRow["tone"] =>
  target !== undefined ? (value < target ? "low" : "ok") : undefined;
const keep = <T>(rows: (T | null)[]) => rows.filter((row): row is T => row !== null);

/** One bar per item, from an "a of b" ratio in the item (falling back to a percentage of 100). */
function ratioBars(title: string, rows: readonly VisualItem[], unit: string, label = (item: VisualItem) => clip(head(item.title)), target?: number): Visual | null {
  const bars = keep(rows.map(item => {
    const found = ratio(item.detail) ?? ratio(item.title);
    if (found && found.max > 0) return { label: label(item), value: found.value, max: found.max, note: `${found.value} of ${found.max} ${unit}`,
      ...(target !== undefined ? { target: target * found.max / 100, tone: tone(100 * found.value / found.max, 100, target) } : found.value > found.max ? { tone: "low" as const } : {}) };
    const share = percent(item.detail) ?? percent(item.title);
    return share === null ? null : { label: label(item), value: share, max: 100, note: `${share}%`, ...(target !== undefined ? { target, tone: tone(share, 100, target) } : {}) };
  }));
  return bars.length ? { kind: "bars", title, rows: bars.slice(0, 20), unit } : null;
}

/** One bar per item from the number before a word ("3 open tasks"), against the largest such number. */
function countBars(title: string, rows: readonly VisualItem[], words: string, unit: string, label = (item: VisualItem) => clip(head(item.title)), on: "all" | "detail" = "all"): Visual | null {
  const found = keep(rows.map(item => { const value = count(on === "all" ? all(item) : item.detail, words); return value === null ? null : { label: label(item), value }; }));
  const max = Math.max(0, ...found.map(row => row.value));
  return found.length && max > 0 ? { kind: "bars", title, unit, rows: found.slice(0, 20).map(row => ({ ...row, max, note: `${row.value} ${unit}` })) } : null;
}

/** One bar per section: how many items each section lists (a briefing's or queue's shape at a glance). */
function sectionCounts(title: string, sections: readonly VisualSection[], skip: RegExp = /^(How |Notes|Assumptions|What this)/): Visual | null {
  const rows = sections.filter(section => !skip.test(section.heading) && section.items.length)
    .map(section => ({ label: clip(section.heading), value: section.items.length }));
  const max = Math.max(0, ...rows.map(row => row.value));
  return rows.length > 1 && max ? { kind: "bars", title, unit: "items", rows: rows.map(row => ({ ...row, max, note: `${row.value} ${row.value === 1 ? "item" : "items"}` })) } : null;
}

/** Items placed on a calendar: the date and first time in each, an end time if a second time or "N minutes" follows. */
function calendar(title: string, rows: readonly { item: VisualItem; tone: Block["tone"]; label?: string }[], fallbackDay?: string): Visual | null {
  const blocks = keep(rows.map(({ item, tone, label }) => {
    const text = all(item);
    const day = isoDate(text) ?? fallbackDay ?? null;
    const times = clocks(text);
    if (!day || !times.length) return null;
    const minutes = count(text, "minutes?|min\\b");
    const end = times[1] !== undefined && times[1] > times[0] ? times[1] : minutes ? times[0] + minutes : null;
    return { day, start: times[0], end, label: clip(label ?? head(item.title), 40), tone };
  }));
  if (!blocks.length) return null;
  const days = [...new Set(blocks.map(block => block.day))].sort().slice(0, 7);
  return { kind: "calendar", title, days, blocks: blocks.filter(block => days.includes(block.day)).slice(0, 60) };
}

/** Dated items on a timeline. A date already past is drawn only when the agent itself called it overdue, so nothing reads as
 *  "to come" once its day has gone. */
function gantt(title: string, rows: readonly { item: VisualItem; overdue?: boolean }[], today: string): Visual | null {
  const found = keep(rows.map(({ item, overdue }, index) => {
    const text = all(item);
    // "closes today" carries no written date; it is the college's today.
    const due = isoDate(text) ?? (/\b(closes|due) today\b/i.test(text) ? today : null);
    return due && (overdue || due >= today) ? { id: `g${index}`, title: clip(head(item.title), 44), due, done: false, overdue: !!overdue } : null;
  }));
  return found.length ? { kind: "gantt", title, items: found.slice(0, 24) } : null;
}

function heat(title: string, rows: readonly VisualItem[], label = (item: VisualItem) => clip(head(item.title).replace(/^Topic:\s*/, ""), 36)): Visual | null {
  const cells = keep(rows.map(item => {
    const share = percent(item.detail) ?? percent(item.title);
    const found = ratio(item.detail);
    return share === null ? null : { label: label(item), value: share, note: found ? `${found.value} of ${found.max} · ${share}%` : `${share}%` };
  }));
  return cells.length ? { kind: "heat", title, cells: cells.slice(0, 40) } : null;
}

function stack(title: string, keys: string[], rows: readonly VisualItem[], read: (text: string) => (number | null)[]): Visual | null {
  const found = keep(rows.map(item => {
    const parts = read(all(item));
    return parts.every(part => part === null) ? null : { label: clip(head(item.title), 32), parts: parts.map(part => part ?? 0) };
  }));
  return found.some(row => row.parts.some(Boolean)) ? { kind: "stack", title, keys, rows: found.slice(0, 20) } : null;
}

// ---- One function per agent: the visual(s) its own result supports. ---------------------------------------------------

type Plan = (sections: readonly VisualSection[], context: { today: string }) => (Visual | null)[];

const studentPlans: Record<string, Plan> = {
  // Daily planner: calendar blocks for classes and the deadlines due around them.
  "AGST-001": sections => [calendar("Your classes and deadlines on a calendar", [
    ...items(sections, /^Classes (today|tomorrow)/).map(item => ({ item, tone: "class" as const })),
    ...items(sections, "Due within two days", "Later").map(item => ({ item, tone: "work" as const, label: `Due: ${head(item.title)}` })),
  ])],
  // Assignment preparation: where the marks are, from the rubric the teacher published.
  "AGST-003": sections => {
    const rows = keep(items(sections, "How it will be marked").map(item => { const points = count(item.title, "points?"); return points === null ? null : { label: clip(item.title.split(" · ")[0]), value: points }; }));
    const total = rows.reduce((sum, row) => sum + row.value, 0);
    return [total ? { kind: "bars", title: "Where the marks are", unit: "points", rows: rows.map(row => ({ ...row, max: total, note: `${row.value} of ${total} points` })) } : null];
  },
  // Exam preparation: revision sessions as calendar blocks, a topic-by-day revision matrix, and attendance against target.
  "AGST-004": sections => {
    const planned = items(sections, "Revision plan", "Already in your study plan");
    const sessions = keep(planned.map(item => {
      const day = isoDate(item.title); const minutes = count(item.title, "minutes?");
      return day && minutes ? { day, minutes, topic: clip(item.detail.split(" · ")[0], 32) } : null;
    }));
    const days = [...new Set(sessions.map(row => row.day))].sort().slice(0, 7);
    const topics = [...new Set(sessions.map(row => row.topic))].slice(0, 12);
    const matrix: Visual | null = sessions.length ? { kind: "matrix", title: "Revision matrix: minutes per topic each day", corner: "Topic", columns: days, unit: "min",
      rows: topics.map(topic => ({ label: topic, cells: days.map(day => sessions.filter(row => row.topic === topic && row.day === day).reduce((sum, row) => sum + row.minutes, 0) || null) })) } : null;
    return [
      calendar("Revision sessions and exams on a calendar", [
        ...planned.map(item => ({ item: { title: item.title, detail: "" }, tone: "work" as const, label: head(item.detail) })),
        ...items(sections, "Upcoming exams").map(item => ({ item, tone: "clash" as const, label: `Exam: ${head(item.title)}` })),
      ]),
      matrix,
      ratioBars("Attendance in these courses", items(sections, "Attendance in these courses"), "classes"),
    ];
  },
  // Career pathway: course outcomes still to reach, as progress so far.
  "AGST-007": sections => [ratioBars("Progress on course outcomes you have not yet attained", items(sections, "Missing evidence").filter(item => percent(item.detail) !== null), "percent")],
  // Scholarship assistant: the eligibility checks, met against not met.
  "AGST-010": sections => {
    const checks = sections.flatMap(section => section.items).map(item => item.detail);
    const met = checks.filter(text => text.startsWith("Met ·")).length, not = checks.filter(text => text.startsWith("Not met")).length,
      unknown = checks.filter(text => text.startsWith("Cannot be checked")).length;
    return [met + not + unknown ? { kind: "donut", title: "Eligibility checks against your records", unit: ["check", "checks"],
      parts: [{ label: "met", count: met, tone: "ok" }, { label: "not met", count: not, tone: "low" }, { label: "cannot be checked here", count: unknown, tone: "warn" }] } : null];
  },
  // Project discovery: places taken in each team.
  "AGST-011": sections => [ratioBars("Places taken in each team", items(sections, "Teams with open places", "Teams you are in"), "places")],
  // Student services: where your requests stand.
  "AGST-012": sections => {
    const states = new Map<string, number>();
    for (const item of sections.flatMap(section => section.items)) { const state = /^Status: ([^·]+)/.exec(item.detail)?.[1].trim(); if (state) states.set(state, (states.get(state) ?? 0) + 1); }
    const toneOf = (state: string) => /declined|rejected/.test(state) ? "low" as const : /resolved|closed|done/.test(state) ? "ok" as const : "warn" as const;
    return [states.size ? { kind: "donut", title: "Your requests by status", unit: ["request", "requests"], parts: [...states].map(([label, n]) => ({ label, count: n, tone: toneOf(label) })) } : null];
  },
  // Campus transport: the route card.
  "AGST-013": sections => {
    const route = items(sections, "Your route and stop")[0];
    const service = items(sections, "Today's service");
    if (!route) return [null];
    const stop = /Your stop: (.+?), about (\d+) minutes/.exec(route.detail);
    return [{ kind: "route", title: "Your route card", route: route.title, direction: head(route.detail),
      stop: stop?.[1] ?? "", offset: stop ? Number(stop[2]) : null,
      departures: keep(service.filter(item => item.title.startsWith("Departs ")).map(item => { const time = clocks(item.title)[0]; return time === undefined ? null : { time, label: head(item.detail) }; })),
      running: service.find(item => item.title.endsWith("bus is running"))?.detail.split(" · ")[1] ?? null }];
  },
  // Club discovery: the club mosaic, clubs by category, yours and the rest.
  "AGST-014": sections => {
    const categories = new Map<string, [number, number]>();
    for (const section of sections.filter(row => /clubs/i.test(row.heading) && !/proposals/i.test(row.heading)))
      for (const item of section.items) {
        const category = item.detail.split(" · ")[1]?.trim(); if (!category) continue;
        const entry = categories.get(category) ?? [0, 0]; entry[section.heading === "Your clubs" ? 0 : 1]++; categories.set(category, entry);
      }
    return [categories.size ? { kind: "stack", title: "Club mosaic: recognized clubs by category", keys: ["Your clubs", "Other clubs"],
      rows: [...categories].sort((a, b) => b[1][0] + b[1][1] - a[1][0] - a[1][1]).slice(0, 12).map(([label, parts]) => ({ label: clip(label, 32), parts })) } : null];
  },
  // Personal portfolio: how many verified records of each kind.
  "AGST-015": sections => [sectionCounts("Verified records by kind", sections.filter(section => !/order/i.test(section.heading)))],
  // Internship discovery and application preparation: closing dates on one line.
  "AGST-006": (sections, { today }) => [gantt("When each opening closes", sections.flatMap(section => section.items).map(item => ({ item })), today)],
  "AGST-009": (sections, { today }) => [gantt("When each opportunity closes or happens", sections.flatMap(section => section.items).map(item => ({ item })), today)],
};

const facultyPlans: Record<string, Plan> = {
  // Teaching preparation: the next classes on a calendar.
  "AGFT-001": (sections, { today }) => [calendar("Your next classes", items(sections, "Lesson outline for your next classes").map(item => ({ item, tone: "class" as const, label: item.title.split(" · ").slice(1).join(" · ") || "Class" }))),
    gantt("Assessments to prepare for, by due date", items(sections, "Assessments to prepare for").map(item => ({ item })), today)],
  // Assessment creation: marks per topic in the selected questions.
  "AGFT-002": sections => {
    const byTopic = new Map<string, number>();
    for (const item of items(sections, "Selected questions")) {
      const parts = item.title.replace(/^\d+\.\s*/, "").split(" · "); const marks = count(item.title, "marks?");
      if (marks !== null) byTopic.set(parts[0], (byTopic.get(parts[0]) ?? 0) + marks);
    }
    const total = [...byTopic.values()].reduce((sum, value) => sum + value, 0);
    return [total ? { kind: "bars", title: "Marks per topic in the selected questions", unit: "marks", rows: [...byTopic].map(([label, value]) => ({ label: clip(label), value, max: total, note: `${value} of ${total} marks` })) } : null];
  },
  // Rubric assistant: the scoring sheet as a rubric matrix.
  "AGFT-003": sections => {
    const rows = keep(items(sections, "Scoring sheet").map(item => {
      const match = /^(.*):\s*(\S+)\s+of\s+(\d+(?:\.\d+)?)$/.exec(item.title);
      return match ? { label: clip(match[1], 40), score: match[2] === "___" ? null : Number(match[2]), max: Number(match[3]) } : null;
    })).filter(row => row.max > 0 && (row.score === null || Number.isFinite(row.score)));
    return [rows.length ? { kind: "rubric", title: "Rubric matrix: each criterion, scored so far", rows } : null];
  },
  // Feedback drafting: rubric scores beside the feedback lines they produced.
  "AGFT-004": sections => {
    const rows = keep(items(sections, "Rubric scores used").map(item => {
      const match = /^(.*):\s*(\d+(?:\.\d+)?)\s+of\s+(\d+(?:\.\d+)?)$/.exec(item.title);
      return match ? { label: clip(match[1], 32), value: Number(match[2]), max: Number(match[3]), note: `${match[2]} of ${match[3]}` } : null;
    }));
    const lines = items(sections, "Feedback you can copy").map(item => item.title).slice(0, 12);
    return [rows.length ? { kind: "split", title: "Scores and the feedback they give", rows, lines } : null];
  },
  // Classroom understanding: concept heatmap, outcome heatmap and class-by-class attendance.
  "AGFT-005": sections => [
    heat("Concept heatmap: first-try answers correct by topic", items(sections, "Results by question-bank topic", "Weakest concepts")
      .filter((item, index, list) => list.findIndex(other => other.title === item.title) === index)),
    heat("Course outcomes attained", items(sections, "Course outcomes"), item => item.title),
    ratioBars("Attendance by class", items(sections, "Attendance by class"), "present", item => clip(item.title, 28)),
  ],
  // Academic intervention: each flagged student's attendance against the minimum.
  "AGFT-006": sections => {
    const rows = keep(items(sections, "Students who may need support").map(item => {
      const match = /Attendance (\d+(?:\.\d+)?)%(?: \(minimum (\d+(?:\.\d+)?)%\))?/.exec(item.detail);
      if (!match) return null;
      const value = Number(match[1]), target = match[2] ? Number(match[2]) : undefined;
      return { label: clip(item.title, 36), value, max: 100, target, tone: tone(value, 100, target), note: `${value}%${target !== undefined ? ` against ${target}%` : ""}` };
    }));
    return [rows.length ? { kind: "bars", title: "Attendance of students who may need support", unit: "percent", rows } : null];
  },
  // Faculty scheduling: the week as calendar blocks, with clashes and free time.
  "AGFT-007": sections => [calendar("Your week: classes, duties, meetings and free time", [
    ...items(sections, "Your commitments").map(item => ({ item, tone: (items(sections, "Clashes").some(clash => clash.title.includes(item.title)) ? "clash" : "class") as Block["tone"] })),
    ...items(sections, "Free time you could offer").map(item => ({ item, tone: "free" as const, label: "Free" })),
  ])],
  // Project supervision: milestones done per research project, and what is due on a timeline.
  "AGFT-009": (sections, { today }) => [
    ratioBars("Milestones done in each project you lead", items(sections, "Research projects you lead"), "milestones"),
    gantt("Milestones due and overdue", [...items(sections, "Overdue milestones").map(item => ({ item, overdue: true })), ...items(sections, "Due in the next two weeks").map(item => ({ item }))], today),
  ],
  // Faculty reporting: evaluation by course, then attendance in each course on one scale.
  "AGFT-011": sections => {
    const courses = sections.filter(section => section.heading !== "How these are counted");
    const evaluation = keep(courses.map(section => {
      const results = section.items.find(row => /results? published$/.test(row.title));
      if (!results) return null;
      return { label: clip(section.heading, 32), parts: [count(results.title, "results? published") ?? 0, count(results.detail, "drafts? awaiting publication") ?? 0, count(results.detail, "awaiting evaluation") ?? 0] };
    }));
    const report: Visual | null = evaluation.some(row => row.parts.some(Boolean)) ? { kind: "stack", title: "Evaluation in each course", keys: ["Results published", "Drafts awaiting publication", "Awaiting evaluation"], rows: evaluation } : null;
    const rows = keep(sections.map(section => {
      const item = section.items.find(row => row.title.startsWith("Attendance:"));
      const found = item ? /(\d+) present of (\d+)/.exec(item.detail) : null;
      const [value, max] = found ? [Number(found[1]), Number(found[2])] : [0, 0];
      return item && max ? { label: clip(section.heading, 32), value, max, note: `${value} of ${max} marks present` } : null;
    }));
    return [report, rows.length ? { kind: "bars", title: "Attendance in each course you teach", unit: "marks", rows } : null];
  },
};

const departmentPlans: Record<string, Plan> = {
  "AGHD-001": sections => [sectionCounts("What needs your attention, by kind", sections.filter(section => section.heading !== "Department totals"))],
  // Workload planning: offerings, classes this week and submissions waiting, per teacher.
  "AGHD-002": sections => [
    stack("Teaching load per teacher", ["Offerings", "Classes in the next 7 days", "Submissions waiting"], items(sections, "Current teaching load"),
      text => [count(text, "offerings?"), count(text, "class(?:es)? in the next"), count(text, "submissions?")]),
    (() => {
      const rows = keep(items(sections, "Current teaching load").map(item => {
        const match = /(\d+(?:\.\d+)?) h of a (\d+(?:\.\d+)?) h weekly limit/.exec(item.detail);
        return match ? { label: clip(item.title, 32), value: Number(match[1]), max: Math.max(Number(match[1]), Number(match[2])), target: Number(match[2]),
          tone: Number(match[1]) > Number(match[2]) ? "low" as const : "ok" as const, note: `${match[1]} h of ${match[2]} h` } : null;
      }));
      return rows.length ? { kind: "bars", title: "Teaching hours against each weekly limit", unit: "hours", rows } as Visual : null;
    })(),
  ],
  // Timetable optimization: scenario compare by week, and room and teacher use in the drafts.
  "AGHD-003": sections => {
    const weeks = keep(items(sections, "Draft timetable by week").map(item => {
      const classes = count(item.detail, "draft class(?:es)?"); const clashes = count(item.detail, "clash(?:es)?") ?? 0;
      return classes === null ? null : { label: item.title.replace(/^Week of /, ""), a: classes, b: clashes };
    }));
    const max = Math.max(0, ...weeks.map(week => Math.max(week.a, week.b)));
    return [
      weeks.length && max ? { kind: "compare", title: "Draft classes and clashes, week by week", series: ["Draft classes", "Clashes"], rows: weeks.map(week => ({ ...week, max, unit: "" })) } : null,
      countBars("Teacher hours in the drafts", items(sections, "Teacher hours in the drafts"), "h\\b", "hours"),
      countBars("Room use in the drafts", items(sections, "Room use in the drafts"), "h\\b", "hours"),
    ];
  },
  "AGHD-004": sections => [heat("Evidence matrix: outcome attainment", items(sections, "Teaching and evaluation: outcome attainment"), item => clip(item.title, 40)),
    ratioBars("Submissions with a published result", items(sections, "Results: published evaluation"), "submissions")],
  "AGHD-005": sections => [countBars("Where approvals are waiting", items(sections, "Bottlenecks"), "items? waiting", "items")],
  // Research coordination: milestones done, and the project network of leads and students.
  "AGHD-006": sections => {
    const teams = items(sections, "Research teams");
    const nodes = teams.map(item => {
      const parts = item.detail.split(" · ");
      const lead = (parts.find(part => part.endsWith("(lead)")) ?? "").replace(/\s*\(lead\)$/, "");
      const members = /^(.*) \(student members?\)$/.exec(parts.find(part => /\(student members?\)$/.test(part)) ?? "")?.[1];
      return { label: clip(item.title, 36), group: "Team", links: [lead, ...(members ? list(members) : [])].filter(Boolean) };
    }).filter(node => node.links.length);
    return [
      ratioBars("Milestones done in each project", items(sections, /^Approved/), "milestones"),
      nodes.length ? { kind: "network", title: "Project network: teams and the people on them", hubLabel: "People", nodes } : null,
    ];
  },
  // Resource planning: utilization bars.
  "AGHD-007": sections => [ratioBars("Room and lab utilization", items(sections, "Busiest rooms and labs"), "bookable hours")],
  // Department improvement: open, overdue and done per owner.
  "AGHD-009": sections => [stack("Improvement actions by owner", ["Open", "Overdue", "Done"], items(sections, "By owner"),
    text => [count(text, "open"), count(text, "overdue"), count(text, "done")])],
};

const leadershipPlans: Record<string, Plan> = {
  // Executive briefing: the figures in the memo as tiles.
  "AGEX-001": sections => {
    const tiles = keep(sections.flatMap(section => section.items).map(item => {
      const match = /^([^:]{3,60}):\s*(\d[\d,]*)$/.exec(item.title);
      return match ? { label: match[1], value: number(match[2]) } : null;
    }));
    return [tiles.length ? { kind: "tiles", title: "The briefing in figures", tiles: tiles.slice(0, 8) } : null];
  },
  // Compare institutional options: objectives tree (criteria by weight, each option's score) and the ranking.
  "AGEX-002": (sections) => {
    const criteria = items(sections, "Scores you entered");
    const branches = keep(criteria.map(item => {
      const match = /^(.*) · weight (\d+(?:\.\d+)?)%$/.exec(item.title);
      if (!match) return null;
      const leaves = keep(item.detail.split(" · ").map(part => { const score = /^(.*)\s(-?\d+(?:\.\d+)?)$/.exec(part); return score ? { label: clip(score[1], 28), value: Number(score[2]), max: 10 } : null; }));
      return { label: match[1], weight: Number(match[2]), leaves };
    }));
    const max = Math.max(10, ...branches.flatMap(branch => branch.leaves.map(leaf => leaf.value)));
    return [
      branches.length ? { kind: "tree", title: "Objectives tree: criteria by weight, and each option's score", root: "Your decision", branches: branches.map(branch => ({ ...branch, leaves: branch.leaves.map(leaf => ({ ...leaf, max })) })) } : null,
      ratioBars("Weighted score of each option", items(sections, "Ranking"), "points", item => clip(item.title.replace(/^\d+\.\s*/, ""))),
    ];
  },
  // Room scenario: now against the scenario, overall and room by room.
  "AGEX-003": sections => {
    const [now, scenario] = [items(sections, "Before and after").find(item => item.title.startsWith("Now:")), items(sections, "Before and after").find(item => item.title.startsWith("Scenario:"))];
    const overall = now && scenario ? [
      { label: "Teaching hours", a: count(now.title, "hours") ?? 0, b: count(scenario.title, "hours") ?? 0 },
      { label: "Share of usable hours", a: percent(now.detail) ?? 0, b: percent(scenario.detail) ?? 0, unit: "%" },
    ] : [];
    const rooms = keep(items(sections, "Rooms over their usable hours").map(item => {
      const projected = count(item.detail, "hours projected"); const current = /now (\d+(?:\.\d+)?)/.exec(item.detail);
      return projected === null || !current ? null : { label: clip(item.title, 28), a: Number(current[1]), b: projected };
    }));
    const max = (rows: { a: number; b: number }[]) => Math.max(1, ...rows.flatMap(row => [row.a, row.b]));
    return [
      overall.length ? { kind: "compare", title: "Scenario chart: now and with your change", series: ["Now", "Scenario"],
        rows: overall.map(row => ({ label: row.label, a: row.a, b: row.b, max: row.unit === "%" ? 100 : max([row]), unit: row.unit ?? " h" })) } : null,
      rooms.length ? { kind: "compare", title: "Rooms over their usable hours", series: ["Now", "Scenario"], rows: rooms.map(row => ({ ...row, max: max(rooms), unit: " h" })) } : null,
    ];
  },
  "AGEX-004": sections => [ratioBars("Programme outcome attainment (level of 3)", items(sections, "Programme outcome attainment").filter(item => /level [\d.]+ of 3/.test(item.title))
    .map(item => ({ title: item.title, detail: item.title })), "levels", item => item.title.split(":")[0])],
  "AGEX-005": sections => [backlog("Service level: open and unassigned", items(sections, "Service requests")),
    countBars("Days each repair has been open", items(sections, "Estate repairs needing attention"), "days open", "days")],
  "AGEX-006": (sections, { today }) => [gantt("Opportunity portfolio: when each call closes", items(sections, "Open calls by deadline", "Research openings on approved projects").map(item => ({ item })), today)],
  "AGEX-007": sections => [countBars("Items to follow up, by owner", items(sections, "Reminder for each owner"), "items?", "items")],
};

const officePlans: Record<string, Plan> = {
  "AGOF-002": sections => [sectionCounts("Waiting for the office, by kind", sections)],
  "AGOF-003": sections => [countBars("Open work per office staff member", items(sections, "Open work per office staff member"), "open items?", "open items")],
  "AGOF-006": sections => [ratioBars("Score of each quote that meets the specification", items(sections, "Ranking of quotes that meet the specification"), "points",
    item => clip(item.title.replace(/^\d+\.\s*/, "")))],
  "AGOF-007": sections => [countBars("Upcoming duties of each invigilator", items(sections, /^Invigilator rotation/), "upcoming dut(?:y|ies)", "duties")],
  // Workflow design: the states and transitions as a state graph, not a list.
  "AGOF-009": sections => {
    const edges = keep(items(sections, "Transition table").map(item => { const match = /^(.+?)\s→\s(.+)$/.exec(item.title); return match ? { from: match[1].trim(), to: match[2].trim() } : null; }));
    const states = items(sections, "States");
    return [edges.length ? { kind: "graph", title: "Workflow state graph", start: states.find(item => item.detail === "First state")?.title ?? null,
      finals: states.filter(item => item.detail === "Final state").map(item => item.title), edges: edges.slice(0, 40) } : null];
  },
  "AGOF-010": sections => [ratioBars("Copies on the shelf", items(sections, /holdings$/i), "copies")],
};

const communityPlans: Record<string, Plan> = {
  "AGCM-002": sections => [countBars("Open tasks per member", items(sections, "Open tasks by member"), "open tasks?", "open tasks")],
  // Volunteer shifts: the shifts on one day, and how many each volunteer takes.
  "AGCM-005": sections => [
    // Shift times carry no date of their own, so the board is one lane for the event.
    calendar("Volunteer board: shifts through the event", items(sections, "Shifts").map(item => ({ item: { title: item.title, detail: "" }, tone: "work" as const, label: item.title.split(" · ")[0] })), "Shifts"),
    countBars("Shifts per volunteer", items(sections, "Shifts per volunteer"), "shifts?", "shifts"),
  ],
  // Budget estimate: the breakdown by category.
  "AGCM-006": sections => [ratioBars("Budget breakdown by category", items(sections, "By category"), "percent")],
  // Team formation: who links to which interest, as a network.
  "AGCM-008": sections => {
    const nodes = keep(sections.flatMap(section => section.items.map(item => {
      const match = /^(?:Interested in|Matches|Expertise): ([^·]+)/.exec(item.detail);
      return match ? { label: clip(item.title, 30), group: /mentor/i.test(section.heading) ? "Mentor" : /team/i.test(section.heading) ? "Team" : "Student", links: list(match[1]) } : null;
    })));
    return [nodes.length ? { kind: "network", title: "Collaborator network: people and teams linked by shared interests", hubLabel: "Interests", nodes: nodes.slice(0, 24) } : null];
  },
  // Tournament fixtures: the rounds as a bracket, and the standings.
  "AGCM-010": sections => {
    const rounds = sections.filter(section => /^Round \d+/.test(section.heading)).map(section => ({
      label: section.heading,
      matches: keep(section.items.map(item => { const match = /^(.+) vs (.+)$/.exec(item.title); return match ? { home: match[1], away: match[2], played: !item.detail.startsWith("Not scheduled") } : null; })),
      rest: section.items.find(item => item.title.endsWith(" rests"))?.title.replace(/ rests$/, ""),
    })).filter(round => round.matches.length);
    return [
      rounds.length ? { kind: "bracket", title: "Fixture bracket, round by round", rounds } : null,
      countBars("Standings: points from recorded results", items(sections, "Standings from recorded results"), "points?", "points", item => item.title.replace(/^\d+\.\s*/, "").split(" · ")[0]),
    ];
  },
  "AGCM-011": sections => [calendar("Training plan for the week", items(sections, "Sessions for coach review", "Already on the team calendar").map(item => ({ item: { title: item.title, detail: item.title.startsWith("Training at") ? item.detail : "" }, tone: "work" as const,
    label: item.title.startsWith("Training at") ? item.title : "Planned session" })))],
  // Club project milestones: the Gantt of tasks due, and tasks done in each set of decisions.
  "AGCM-012": (sections, { today }) => [
    gantt("Club tasks on a timeline", [...items(sections, "Overdue tasks").map(item => ({ item, overdue: true })), ...items(sections, /^Due in the next/).map(item => ({ item }))], today),
    ratioBars("Tasks done in each set of decisions", items(sections, "Milestones"), "tasks", item => clip(item.title.split(" · ")[0])),
  ],
  "AGCM-013": sections => {
    const rows = keep(items(sections, "Events held in the period").map(item => {
      const match = /(\d+) registered, (\d+) attendance verified/.exec(item.detail);
      return match ? { label: clip(item.title, 28), a: Number(match[1]), b: Number(match[2]) } : null;
    }));
    const max = Math.max(1, ...rows.flatMap(row => [row.a, row.b]));
    return [rows.length ? { kind: "compare", title: "Registered and verified attendance at each event", series: ["Registered", "Attendance verified"], rows: rows.map(row => ({ ...row, max, unit: "" })) } : null];
  },
};

/** "N open, M with nobody assigned" per queue, as open against unassigned. */
function backlog(title: string, rows: readonly VisualItem[]): Visual | null {
  const found = keep(rows.map(item => { const open = count(item.detail, "open"); return open === null ? null : { label: clip(item.title.replace(/^Open /, ""), 28), a: open, b: count(item.detail, "with nobody assigned") ?? 0 }; }));
  const max = Math.max(0, ...found.map(row => row.a));
  return found.length && max ? { kind: "compare", title, series: ["Open", "With nobody assigned"], rows: found.map(row => ({ ...row, max, unit: "" })) } : null;
}

const campusPlans: Record<string, Plan> = {
  // Route planning: route compare by departure, and stop use.
  "AGCP-001": sections => [
    ratioBars("Seats filled by departure", items(sections, "Trip loads by departure").map(item => ({ ...item, detail: item.detail.replace(/(\d+) riders in (\d+) seats/, "$1 of $2") })), "seats"),
    countBars("Boardings at each stop on completed trips", items(sections, "Stop use"), "boardings?", "boardings", item => item.title.replace(/^\d+\.\s*/, "")),
  ],
  "AGCP-002": sections => {
    const parts = [["Running now", "ok"], ["Not started", "warn"], ["Completed or cancelled", "ok"]] as const;
    const counted = parts.map(([heading, tone]) => ({ label: heading.toLowerCase(), count: items(sections, heading).length, tone }));
    return [counted.some(part => part.count) ? { kind: "donut", title: "Today's trips by state", unit: ["trip", "trips"], parts: counted.map(part => ({ ...part, tone: part.tone as "ok" | "warn" })) } : null];
  },
  // Arrival estimate accuracy: route compare, within 2 and within 5 minutes.
  "AGCP-004": sections => {
    const rows = keep(items(sections, "By route").map(item => {
      const two = /(\d+(?:\.\d+)?)% within 2 min/.exec(item.detail), five = /(\d+(?:\.\d+)?)% within 5 min/.exec(item.detail);
      return two && five ? { label: clip(item.title, 24), a: Number(two[1]), b: Number(five[1]), max: 100, unit: "%" } : null;
    }));
    return [rows.length ? { kind: "compare", title: "Route compare: estimates within 2 and 5 minutes", series: ["Within 2 min", "Within 5 min"], rows } : null];
  },
  // Bus capacity: capacity bars by route and for the fullest trips.
  "AGCP-005": sections => [
    ratioBars("Seats filled by departure hour", items(sections, "Busiest departure hours").map(item => ({ ...item, detail: item.detail.replace(/(\d+) boardings in (\d+) seats/, "$1 of $2") })), "seats"),
    ratioBars("Seats filled on each route", items(sections, "By route").map(item => ({ ...item, detail: item.detail.replace(/(\d+) boardings in (\d+) seats/, "$1 of $2") })), "seats"),
    ratioBars("Fullest trips", items(sections, /^Trips at or above/).map(item => ({ ...item, detail: item.detail.replace(/(\d+) riders boarded for (\d+) seats/, "$1 of $2") })), "seats"),
  ],
  "AGCP-006": sections => [countBars("Work queue: days each fault has been open", items(sections, "Open faults by bus"), "days?", "days", item => clip(item.title, 40), "detail"),
    countBars("Days since each bus was last serviced", items(sections, "Buses due for service"), "days? ago", "days", undefined, "detail")],
  // Room or lab slot: availability calendar, one lane per room.
  "AGCP-007": sections => {
    const section = sections.find(row => row.heading.startsWith("Free times on"));
    const blocks = section ? section.items.flatMap(item => {
      const spans = [...item.detail.matchAll(/(\d{1,2}:\d{2}(?:\s*[ap]\.?\s?m\.?)?)\s*[–-]\s*(\d{1,2}:\d{2}(?:\s*[ap]\.?\s?m\.?)?)/gi)];
      return spans.map(span => ({ day: clip(item.title.split(" · ")[0], 20), start: clocks(span[1])[0], end: clocks(span[2])[0], label: "Free", tone: "free" as const }))
        .filter(block => block.start !== undefined && block.end !== undefined && block.end > block.start);
    }) : [];
    const rooms = [...new Set(blocks.map(block => block.day))].slice(0, 7);
    return [blocks.length ? { kind: "calendar", title: "Availability calendar: free times in each room", days: rooms, blocks: blocks.filter(block => rooms.includes(block.day)) } : null];
  },
  "AGCP-008": sections => {
    const rows = keep(items(sections, "More students than seats").map(item => {
      const seats = count(item.title, "seats?"); const students = count(item.detail, "students?");
      return seats && students ? { label: clip(item.title.split(":")[0].replace(/\s*\(.*\)$/, ""), 28), value: students, max: Math.max(students, seats), target: seats, tone: "low" as const, note: `${students} students for ${seats} seats` } : null;
    }));
    return [rows.length ? { kind: "bars", title: "Capacity bars: students against seats", unit: "students", rows } : null];
  },
  "AGCP-009": sections => [backlog("Backlog: open and unassigned in each queue", items(sections, "Backlog at a glance")), countBars("Open repairs by age", items(sections, "Open repairs by age"), "repairs?", "repairs"),
    countBars("Open repairs by owner", items(sections, "Open repairs by owner"), "repairs?", "repairs")],
};

const plans: Record<string, Plan> = { ...studentPlans, ...facultyPlans, ...departmentPlans, ...leadershipPlans, ...officePlans, ...communityPlans, ...campusPlans };

/** The registry IDs that have a chart of their own result. */
export const visualAgents = Object.keys(plans);

/** The charts an agent's saved result supports; empty when the result holds none of the figures they need. */
export function agentVisuals(agentId: string, sections: readonly VisualSection[], today: string): Visual[] {
  const plan = plans[agentId];
  if (!plan) return [];
  try {
    return plan(sections, { today }).filter((visual): visual is Visual => visual !== null);
  } catch {
    // A result written in a shape these readers do not know shows its text list only.
    return [];
  }
}

/** Row 345: a chart for a short AURA answer whose items carry figures (attendance "a of b", times, counts). */
export function answerVisual(capability: string | null, summary: string, rows: readonly VisualItem[], today: string): Visual | null {
  if (!rows.length) return null;
  if (capability === "list_my_attendance") {
    return ratioBars("Your attendance in each course", rows.map(item => ({ title: item.title, detail: item.title })), "classes",
      item => clip(item.title.split(" · ")[0], 28), undefined);
  }
  if (capability === "list_my_timetable")
    return calendar("Your next seven days", rows.map(item => ({ item: { title: item.title, detail: "" }, tone: "class" as const, label: item.title.split(" · ")[1] ?? "Class" })));
  if (capability === "list_pending_assignments")
    return gantt("When your work is due", rows.map(item => ({ item })), today);
  if (capability === "list_pending_evaluations") {
    const found = keep(rows.map(item => /^\d+$/.test(item.detail) ? { label: item.title, value: Number(item.detail) } : null));
    const max = Math.max(0, ...found.map(row => row.value));
    return found.length && max ? { kind: "bars", title: summary || "Evaluation queue", unit: "submissions", rows: found.map(row => ({ ...row, max, note: `${row.value}` })) } : null;
  }
  return null;
}
