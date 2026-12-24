import { wallTime } from "../../time-format";
import { z } from "zod";
import { attendanceSummary } from "../../academic-day";
import { attendancePercentage } from "../../attendance-math";
import { certificates, kindLabel } from "../../certificates";
import { visibleClubDepartments } from "../../club-departments";
import { catalogOptions, clubs, ownClubMemberships, upcomingEvents } from "../../club-views";
import { changeMentorDiscovery, mentorDiscovery } from "../../mentor-discovery";
import { opportunities } from "../../opportunities";
import { countedPhrase, marksPercent, meetsMinimum, ownPublishedMarks, type PublishedMarks } from "../../published-marks";
import { scholarshipSchemes } from "../../scholarships";
import { myOutcomeEvidence } from "../../outcomes";
import { attendanceEligibility, publishedPolicies } from "../../policies";
import { studentOpenings } from "../../research-openings";
import { changeResearchTeam, researchTeams, type ResearchTeam } from "../../research-teams";
import type { Scope } from "../../scope";
import { inSavedOrder, orderPortfolio, portfolioCandidates, setPortfolioItem, type PortfolioEntry } from "../../student-life";
import { studentRecord } from "../../student-records";
import { transportCatalog } from "../../transport/catalog";
import { riderDisruptions } from "../../transport/disruptions";
import { riderReplacements } from "../../transport/incident-responses";
import { studentTimeline } from "../../transport/student-timeline";
import { studentActiveTrip } from "../../transport/trips";
import { clip, isoDay, plural, when } from "./format";
import { defineAgent, type AgentDraft, type AgentItem, type AgentPreview, type AgentSection, type CatalogAgent } from "./types";
import { viewerLocale, localeDateFormat } from "../../locale-format";

// AGST-009..011, AGST-013..015 student opportunity and campus agents. Every read goes through the student's own
// access-checked domain readers; nothing here queries tables, publishes, joins, messages or changes access.

// ---- shared helpers -------------------------------------------------------------------------------------------
const stopWords = new Set(["and", "the", "for", "with", "from", "into", "about", "that", "this", "are", "you", "your", "our", "any", "all"]);
/** Plain interest words typed by the student (lower case, 3+ characters, at most 12). */
export function interestWords(text?: string) {
  return [...new Set((text ?? "").toLowerCase().split(/[^a-z0-9+#]+/).filter(word => word.length >= 3 && !stopWords.has(word)))].slice(0, 12);
}
const matches = (words: string[], ...texts: (string | null | undefined)[]) => {
  const haystack = texts.filter(Boolean).join(" ").toLowerCase();
  return words.filter(word => haystack.includes(word));
};
const matchNote = (found: string[]) => found.length ? ` · Matches ${found.join(", ")}` : "";
// Calendar dates (YYYY-MM-DD) are already local to the institution, so they are shown without a time-zone shift.
const dateOnly = (value: string) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
const daysLeft = (value: string, timezone: string) =>
  Math.round((Date.parse(`${value}T00:00:00Z`) - Date.parse(`${isoDay(new Date(), timezone)}T00:00:00Z`)) / 86_400_000);
const closes = (value: string, timezone: string) => {
  const left = daysLeft(value, timezone);
  return `Closes ${dateOnly(value)} (${left <= 0 ? "today" : left === 1 ? "tomorrow" : `in ${left} days`})`;
};
const clock = (value: Date | string, timezone: string) =>
  localeDateFormat({ timeStyle: "short", timeZone: timezone }).format(new Date(value));
const interestField = { name: "interest", label: "What are you interested in?", kind: "text", max: 200,
  help: "A few words, for example robotics, coding or design. Leave empty to see everything by date." } as const;
const interestInput = z.string().trim().max(200).optional();

// ---- AGST-009 Opportunity radar ------------------------------------------------------------------------------------
const radarKinds = { any: "Competitions and hackathons", competition: "Competitions only", hackathon: "Hackathons only" } as const;
type Listing = Awaited<ReturnType<typeof opportunities>>["rows"][number];

const opportunityRadar = defineAgent({
  id: "AGST-009", key: "opportunity-radar", area: "student", version: 1, mode: "deterministic", roles: ["student"],
  label: "Opportunity radar", purpose: "Finds open competitions, hackathons and club events you can join, best match and earliest deadline first.",
  tools: [
    { name: "list_competitions", domainService: "opportunities", permission: "Current student; open, verified listings of own college" },
    { name: "list_hackathons", domainService: "opportunities", permission: "Current student; open, verified listings of own college" },
    { name: "list_club_events", domainService: "upcomingEvents", permission: "Published club events open to students or to the student's own clubs" },
  ],
  maxToolCalls: 3,
  fields: [
    interestField,
    { name: "kind", label: "Show", kind: "select", options: Object.entries(radarKinds).map(([value, label]) => ({ value, label })) },
  ],
  input: z.object({ interest: interestInput, kind: z.enum(["any", "competition", "hackathon"]).default("any") }).strict(),
  async plan(context, input) {
    const { scope, timezone } = context;
    const words = interestWords(input.interest);
    const kinds: ("competition" | "hackathon")[] = input.kind === "any" ? ["competition", "hackathon"] : [input.kind];
    const listings: Listing[] = [];
    for (const kind of kinds) {
      const page = await context.call(kind === "competition" ? "list_competitions" : "list_hackathons",
        () => opportunities(scope, { kind, query: "", page: 1 }), value => value.rows.length);
      listings.push(...page.rows);
    }
    const ranked = listings.map(row => ({ row, found: matches(words, row.title, row.sponsor, row.eligibility, row.department) }))
      .sort((a, b) => b.found.length - a.found.length || a.row.deadline.localeCompare(b.row.deadline) || a.row.title.localeCompare(b.row.title));
    const events = (await context.call("list_club_events", () => upcomingEvents(scope, 20)))
      .map(row => ({ row, found: matches(words, row.title, row.club, row.location) }))
      .sort((a, b) => b.found.length - a.found.length || new Date(a.row.starts_at).getTime() - new Date(b.row.starts_at).getTime());
    const soon = listings.filter(row => daysLeft(row.deadline, timezone) <= 7).length;
    const matched = ranked.filter(item => item.found.length).length + events.filter(item => item.found.length).length;
    return {
      summary: `${plural(listings.length, "open listing")} (${soon} closing within a week) and ${plural(events.length, "club event")} coming up.` +
        (words.length ? ` ${plural(matched, "result")} match${matched === 1 ? "es" : ""} your interests.` : ""),
      sections: [
        { heading: radarKinds[input.kind], empty: "No open competitions or hackathons are listed for you right now.",
          items: ranked.slice(0, 20).map(({ row, found }) => ({ title: row.title,
            detail: `${row.kind === "hackathon" ? "Hackathon" : "Competition"} · ${row.sponsor} · ${closes(row.deadline, timezone)}${matchNote(found)} · Eligibility: ${clip(row.eligibility, 160)}`,
            href: `/opportunities?kind=${row.kind}`, source: "Verified listing in your college's opportunities directory" })) },
        { heading: "Club events coming up", empty: "No published club events are open to you right now.",
          items: events.slice(0, 15).map(({ row, found }) => ({ title: row.title,
            detail: `${row.club} · ${when(row.starts_at, timezone)} · ${row.location}${matchNote(found)}`,
            href: `/clubverse/${row.club_id}`, source: "Published club event" })) },
      ],
    };
  },
});

// ---- AGST-010 Scholarship assistant --------------------------------------------------------------------------------
type CheckState = "Met" | "Not met" | "Cannot be checked here";
type Check = { state: CheckState; item: AgentItem };
type AttendanceRow = { course: string; percent: string | null };
type OwnFacts = {
  record: Awaited<ReturnType<typeof studentRecord>>;
  attendance: AttendanceRow[];
  policy: { title: string; version: number; threshold: number } | null;
  bonafide: { issued_at: Date | null } | null;
  /** Own published marks; null when nothing being checked asks for marks, so they are not read at all. */
  marks: PublishedMarks | null;
};
/** Rules an office-posted scheme states as fields rather than wording. */
type SchemeRule = { min_semester: number; max_semester: number; min_marks_percent: number | null };
const yearWords: Record<string, number> = { first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, final: 4 };
const cannot = (title: string, detail: string, source: string, href?: string): Check =>
  ({ state: "Cannot be checked here", item: { title, detail: `Cannot be checked here · ${detail}`, source, ...(href ? { href } : {}) } });

function attendanceCheck(threshold: number, facts: OwnFacts, rule: string): Check {
  const title = `Attendance of at least ${threshold}%`;
  const rows = facts.attendance.filter(row => row.percent !== null);
  if (!rows.length) return cannot(title, "No attendance has been recorded for you yet.", "Your recorded attendance", "/timetable");
  const lowest = rows.reduce((low, row) => Number(row.percent) < Number(low.percent) ? row : low);
  const met = rows.every(row => Number(row.percent) >= threshold);
  return { state: met ? "Met" : "Not met", item: { title,
    detail: `${met ? "Met" : "Not met"} · Your lowest course attendance is ${lowest.percent}% (${lowest.course}) across ${plural(rows.length, "course")}${rule}.`,
    href: "/timetable", source: "Your recorded attendance" } };
}

const marksSource = "Your published assignment results";
const marksCounted = (m: PublishedMarks) => m.results ? ` Counted: ${m.marks} of ${m.max} marks from ${plural(m.results, "published result")} in ${m.courses.join(", ")}.` : "";
/** Minimum marks percentage checked against the student's own published results only. A college scheme's own minimum is
 * checked exactly as the office check runs it (lib/scholarships.ts), so no published marks means it is not met. */
function marksCheck(minimum: number, marks: PublishedMarks | null, college: boolean): Check {
  const title = college ? `Published marks of at least ${minimum}%` : `Marks of at least ${minimum}%`;
  if (!marks || !marks.results) {
    const none = "You have no published marks on your current courses yet. Marks not yet published are not counted.";
    return college ? { state: "Not met", item: { title, detail: `Not met · ${none}`, href: "/history", source: marksSource } } : cannot(title, none, marksSource, "/history");
  }
  const met = meetsMinimum(marks, minimum);
  return { state: met ? "Met" : "Not met", item: { title,
    detail: `${met ? "Met" : "Not met"} · Your published marks come to ${marksPercent(marks)}%.${marksCounted(marks)} Marks not yet published are not counted.${college ? "" : " The sponsor may also look at university results."}`,
    href: "/history", source: marksSource } };
}
/** A marks percentage named in the wording, such as "at least 60% marks" or "aggregate of 65 percent". */
export function marksMinimum(text: string) {
  const found = text.match(/(\d{2,3}(?:\.\d+)?)\s*(?:%|percent)\s+(?:(?:or|and)\s+(?:more|above)\s+)?(?:(?:of|in)\s+(?:the\s+)?(?:total\s+)?)?(?:marks|aggregate)\b|\b(?:marks|aggregate)\s+(?:of\s+)?(?:at\s+least\s+|not\s+less\s+than\s+|above\s+|over\s+|minimum\s+(?:of\s+)?)?(\d{2,3}(?:\.\d+)?)\s*(?:%|percent)/i);
  const value = found ? Number(found[1] ?? found[2]) : NaN;
  return value > 0 && value <= 100 ? value : null;
}

/** Reads the requirement wording, and any rules a college scheme states as fields, and checks each part it can against the
 * student's own verified records. */
export function scholarshipChecks(text: string, facts: OwnFacts, timezone: string, scheme?: SchemeRule): Check[] {
  const checks: Check[] = [];
  const record = facts.record;
  const current = Boolean(record?.current && record.sections.length);
  checks.push({ state: current ? "Met" : "Not met", item: { title: "Enrolled as a current student",
    detail: current ? `Met · You are on ${plural(record!.sections.length, "current section")} (${record!.sections.join(", ")}).` : "Not met · No current course enrolment is on your record.",
    href: "/profile", source: "Your student record" } });
  const percent = text.match(/(\d{2,3}(?:\.\d+)?)\s*%[^.;\n%]{0,40}attendance|attendance[^.;\n%]{0,40}?(\d{2,3}(?:\.\d+)?)\s*%/i);
  if (percent) checks.push(attendanceCheck(Number(percent[1] ?? percent[2]), facts, ""));
  else if (/attendance/i.test(text)) {
    checks.push(facts.policy ? attendanceCheck(facts.policy.threshold, facts, `, against the college rule in ${facts.policy.title} (version ${facts.policy.version})`)
      : cannot("Attendance requirement", "The wording names no percentage and no approved attendance policy is published.", "Requirement wording"));
  }
  const year = text.match(/\b(first|second|third|fourth|final|1st|2nd|3rd|4th)[\s-]*year/i);
  const semester = text.match(/semester\s*(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)?\s*semester/i);
  if (scheme) {
    const range = scheme.min_semester === scheme.max_semester ? `semester ${scheme.min_semester}` : `semesters ${scheme.min_semester} to ${scheme.max_semester}`;
    const title = `Studying in ${range}`;
    if (!record?.semester) checks.push(cannot(title, "Your semester is not on your record yet. Ask the office to add it.", "Your student record", "/requests"));
    else {
      const met = record.semester >= scheme.min_semester && record.semester <= scheme.max_semester;
      checks.push({ state: met ? "Met" : "Not met", item: { title, detail: `${met ? "Met" : "Not met"} · Your record shows semester ${record.semester}.`, href: "/profile", source: "Your student record" } });
    }
  }
  if (year || semester) {
    const yearWord = year?.[1].toLowerCase();
    const wantedSemester = semester ? Number(semester[1] ?? semester[2]) : null;
    const title = yearWord ? `Studying in ${yearWord} year${yearWord === "final" ? " (taken as year 4)" : ""}` : `Studying in semester ${wantedSemester}`;
    if (!record?.semester) checks.push(cannot(title, "Your semester is not on your record yet. Ask the office to add it.", "Your student record", "/requests"));
    else {
      const met = yearWord ? Math.ceil(record.semester / 2) === yearWords[yearWord] : record.semester === wantedSemester;
      checks.push({ state: met ? "Met" : "Not met", item: { title, detail: `${met ? "Met" : "Not met"} · Your record shows semester ${record.semester}.`, href: "/profile", source: "Your student record" } });
    }
  }
  if (/\busn\b|university seat|registration number/i.test(text)) {
    checks.push({ state: record?.usn ? "Met" : "Not met", item: { title: "University seat number on record",
      detail: record?.usn ? "Met · Your seat number is on your record." : "Not met · No seat number is on your record yet. Ask the office to add it.",
      href: record?.usn ? "/profile" : "/requests", source: "Your student record" } });
  }
  if (/bonafide|enrol(?:l)?ment certificate|study certificate/i.test(text)) {
    checks.push({ state: facts.bonafide ? "Met" : "Not met", item: { title: "Bonafide (enrollment) certificate",
      detail: facts.bonafide ? `Met · Issued${facts.bonafide.issued_at ? ` on ${when(facts.bonafide.issued_at, timezone)}` : ""}; its verification code is on your Certificates page.`
        : "Not met · You have no issued bonafide certificate. You can ask the office for one from Service requests.",
      href: facts.bonafide ? "/certificates" : "/requests", source: "Your issued certificates" } });
  }
  const minimum = scheme?.min_marks_percent ?? marksMinimum(text);
  if (minimum) checks.push(marksCheck(minimum, facts.marks, Boolean(scheme?.min_marks_percent)));
  if (/cgpa|sgpa|\bgpa\b/i.test(text))
    checks.push(cannot("Grade point average", "NEXUS does not hold your official CGPA. Work it out from your VTU results on Results and SGPA; the sponsor checks your grade card.", "Requirement wording", "/results"));
  else if (!minimum && /marks|grade|merit|percentage of|aggregate/i.test(text))
    checks.push(cannot("Marks or grade criteria", "The wording names no marks percentage to compare with your published marks. The sponsor judges this.", "Requirement wording", "/exams"));
  if (/income|family|category|community|minority|domicile|resident|disab|gender|women|girls?\b|nationality|citizen/i.test(text))
    checks.push(cannot("Personal documents", "NEXUS does not hold income, category, residence or similar documents. Check these with the sponsor.", "Requirement wording"));
  return checks;
}

const scholarshipAssistant = defineAgent({
  id: "AGST-010", key: "scholarship-assistant", area: "student", version: 2, mode: "deterministic", roles: ["student"],
  label: "Scholarship assistant", purpose: "Checks each open scholarship's requirements against your own records and says what still needs proof.",
  tools: [
    { name: "list_scholarships", domainService: "opportunities", permission: "Current student; open, verified listings of own college" },
    { name: "list_college_schemes", domainService: "scholarshipSchemes", permission: "Current student; open schemes posted by the own college's office" },
    { name: "list_scholarship_policies", domainService: "publishedPolicies", permission: "Approved policies addressed to students" },
    { name: "read_attendance_eligibility", domainService: "attendanceEligibility", permission: "Own attendance against the approved attendance policy" },
    { name: "read_own_attendance", domainService: "attendanceSummary", permission: "Own recorded attendance" },
    { name: "read_own_record", domainService: "studentRecord", permission: "Own student record" },
    { name: "list_own_certificates", domainService: "certificates", permission: "Own issued certificates" },
    { name: "read_own_published_marks", domainService: "ownPublishedMarks", permission: "Own published assignment results on current courses; read only when a requirement names a marks percentage" },
  ],
  maxToolCalls: 8,
  fields: [{ name: "scholarship", label: "Scholarship", kind: "select", optionsFrom: "scholarships", help: "Leave empty to check every open scholarship." }],
  input: z.object({ scholarship: z.uuid().optional() }).strict(),
  async options(scope: Scope) {
    if (scope.role !== "student") return { scholarships: [] };
    const [{ rows }, schemes] = await Promise.all([opportunities(scope, { kind: "scholarship", query: "", page: 1 }), scholarshipSchemes(scope)]);
    return { scholarships: [...schemes.map(row => ({ value: row.id, label: `${clip(row.name, 64)} (college scheme)` })),
      ...rows.map(row => ({ value: row.id, label: clip(row.title, 80) }))] };
  },
  async plan(context, input) {
    const { scope, timezone } = context;
    const listings = (await context.call("list_scholarships", () => opportunities(scope, { kind: "scholarship", query: "", page: 1 }), value => value.rows.length))
      .rows.filter(row => !input.scholarship || row.id === input.scholarship);
    const schemes = (await context.call("list_college_schemes", () => scholarshipSchemes(scope), value => value.length))
      .filter(row => row.open && (!input.scholarship || row.id === input.scholarship));
    const policies = (await context.call("list_scholarship_policies", () => publishedPolicies(scope)))
      .filter(policy => /scholarship/i.test(`${policy.title} ${policy.body}`));
    const eligibility = await context.call("read_attendance_eligibility", () => attendanceEligibility(scope), value => value?.rows.length ?? 0);
    const attendance: AttendanceRow[] = eligibility ? eligibility.rows
      : (await context.call("read_own_attendance", () => attendanceSummary(scope)))
        .map(row => ({ course: row.course, percent: attendancePercentage(row.present, row.recorded) }));
    const record = await context.call("read_own_record", () => studentRecord(scope, scope.account));
    const issued = (await context.call("list_own_certificates", () => certificates(scope))).filter(row => row.state === "issued");

    type Subject = { heading: string; text: string; first: AgentItem; scheme?: SchemeRule };
    const subjects: Subject[] = schemes.length || listings.length
      ? [...schemes.map(row => ({ heading: row.name, text: row.summary, scheme: row,
        first: { title: `${row.sponsor} · ${closes(row.closes_on, timezone)}`, detail: `Scheme posted by your college office: ${clip(row.summary, 400)}`,
          href: "/scholarships", source: "Scholarship scheme posted by your college office" } })),
      ...listings.map(row => ({ heading: row.title, text: row.eligibility,
        first: { title: `${row.sponsor} · ${closes(row.deadline, timezone)}`, detail: `Eligibility as listed: ${clip(row.eligibility, 400)}`,
          href: "/opportunities?kind=scholarship", source: "Verified scholarship listing" } }))].slice(0, 6)
      : input.scholarship ? [] : policies.slice(0, 5).map(policy => ({ heading: policy.title, text: policy.body,
        first: { title: `Approved policy, version ${policy.version}`, detail: clip(policy.body, 400), href: "/policies", source: `Approved policy: ${clip(policy.title, 150)}` } }));
    // Marks are read only when something being checked names a marks percentage.
    const marks = subjects.some(subject => subject.scheme?.min_marks_percent || marksMinimum(subject.text))
      ? await context.call("read_own_published_marks", () => ownPublishedMarks(scope), value => value?.results ?? 0) : null;
    const facts: OwnFacts = { record, attendance, marks, bonafide: issued.find(row => row.kind === "bonafide") ?? null,
      policy: eligibility ? { title: eligibility.policy.title, version: eligibility.policy.version, threshold: eligibility.policy.threshold } : null };

    const sections: AgentSection[] = [];
    const tally: Record<CheckState, number> = { Met: 0, "Not met": 0, "Cannot be checked here": 0 };
    for (const subject of subjects) {
      const checks = scholarshipChecks(subject.text, facts, timezone, subject.scheme);
      for (const check of checks) tally[check.state] += 1;
      sections.push({ heading: clip(subject.heading, 110), items: [subject.first, ...checks.map(check => check.item)] });
    }
    if (!subjects.length) sections.push({ heading: "Your records scholarships usually ask for",
      items: scholarshipChecks("attendance bonafide semester", facts, timezone).map(check => check.item) });
    sections.push({ heading: "What this assistant cannot check", items: [
      { title: "The final decision", detail: "Only the sponsor decides eligibility and awards. This checklist compares the published wording with your records in NEXUS.", source: "How this assistant works" },
      { title: "Marks NEXUS counts", detail: `Only your own published assignment results on the courses you are enrolled on now${marks ? ` (${countedPhrase(marks)})` : ""}. Marks not yet published, university results, CGPA and SGPA are not counted.`, source: "How this assistant works" },
      { title: "Documents NEXUS does not hold", detail: "Income, category, residence, bank and identity documents are never read or stored here. Prepare them yourself.", source: "How this assistant works" },
    ] });
    const fromListings = subjects.filter(subject => !subject.scheme).length;
    const kind = !schemes.length && !listings.length ? "approved scholarship policy"
      : !fromListings ? "open college scheme" : fromListings === subjects.length ? "open scholarship listing" : "open scholarship";
    return {
      summary: subjects.length
        ? `Checked ${plural(subjects.length, kind, kind === "approved scholarship policy" ? "approved scholarship policies" : undefined)}: ${tally.Met} requirement${tally.Met === 1 ? "" : "s"} met, ${tally["Not met"]} not met and ${tally["Cannot be checked here"]} that need proof outside NEXUS.`
        : input.scholarship ? "That scholarship is no longer open. Run the assistant again without choosing one."
          : "No open scholarship listings, college schemes or approved scholarship policies are published for you. Here is what your records show.",
      sections,
    };
  },
});

// ---- AGST-011 Project discovery ------------------------------------------------------------------------------------
// A draft names one open team ("team:<project>") or one published mentor ("mentor:<teacher account>").
const approachValue = z.string().trim().regex(/^(team:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|mentor:[A-Za-z0-9_-]{1,100})$/);
const openTeam = (team: ResearchTeam) => !team.joined && !team.closed && team.size < team.capacity;
const projectDiscovery = defineAgent({
  id: "AGST-011", key: "project-discovery", area: "student", version: 2, mode: "deterministic", roles: ["student"],
  label: "Project discovery", purpose: "Finds research openings, teams that welcome new members and mentors who have offered to guide students.",
  tools: [
    { name: "list_research_openings", domainService: "studentOpenings", permission: "Current student on a course in the project's department" },
    { name: "list_research_teams", domainService: "researchTeams", permission: "Open teams of approved projects and own memberships" },
    { name: "list_mentor_listings", domainService: "mentorDiscovery", permission: "Published opt-in listings of current faculty and own contact requests" },
  ],
  maxToolCalls: 3,
  fields: [interestField,
    { name: "approach", label: "Join a team or ask a mentor", kind: "select", optionsFrom: "approaches", help: "Leave empty to only see what is open. Nothing is sent until you confirm." },
    { name: "message", label: "Message to the mentor", kind: "textarea", max: 500, help: "Only for a mentor request. You can edit it before you confirm." }],
  input: z.object({ interest: interestInput, approach: approachValue.optional(), message: z.string().trim().max(500).optional() }).strict(),
  async options(scope: Scope) {
    if (scope.role !== "student") return { approaches: [] };
    const [teams, mentors] = await Promise.all([researchTeams(scope, 1), mentorDiscovery(scope, 1)]);
    return { approaches: [
      ...teams.filter(openTeam).map(team => ({ value: `team:${team.project_id}`, label: clip(`Join team: ${team.title}`, 80) })),
      ...mentors.listings.filter(row => row.state === "published").map(row => ({ value: `mentor:${row.id}`, label: clip(`Ask mentor: ${row.name}`, 80) })),
    ] };
  },
  async plan(context, input): Promise<AgentPreview> {
    const { scope, timezone } = context;
    const words = interestWords(input.interest);
    const rank = <T>(rows: T[], text: (row: T) => string[], tie: (a: T, b: T) => number) => rows
      .map(row => ({ row, found: matches(words, ...text(row)) }))
      .sort((a, b) => b.found.length - a.found.length || tie(a.row, b.row));
    const openings = rank((await context.call("list_research_openings", () => studentOpenings(scope, 1))).slice(0, 12),
      row => [row.title, row.summary, row.department], (a, b) => a.deadline.localeCompare(b.deadline));
    const teams = await context.call("list_research_teams", () => researchTeams(scope, 1));
    const joined = teams.filter(team => team.joined);
    const open = rank(teams.filter(openTeam).slice(0, 12), row => [row.title], (a, b) => a.title.localeCompare(b.title));
    const mentors = await context.call("list_mentor_listings", () => mentorDiscovery(scope, 1), value => value.listings.length + value.requests.length);
    const listings = rank(mentors.listings.filter(row => row.state === "published"), row => [row.name, row.expertise], (a, b) => a.name.localeCompare(b.name));
    const found = [...openings, ...open, ...listings].filter(item => item.found.length).length;
    // The draft is built only from rows the domain readers returned; the domain service re-checks everything on confirmation.
    const [kind, target] = input.approach ? [input.approach.slice(0, input.approach.indexOf(":")), input.approach.slice(input.approach.indexOf(":") + 1)] : [];
    const team = kind === "team" ? teams.find(row => row.project_id === target && openTeam(row)) : undefined;
    const mentor = kind === "mentor" ? listings.find(({ row }) => row.id === target)?.row : undefined;
    const draft: AgentDraft | undefined = team ? { label: clip(`Join research team: ${team.title}`, 120), target: "You become a member of this research team. The project lead sees you in the team.",
      fields: { approach: `team:${team.project_id}` }, fieldLabels: { approach: "Team" }, fixed: { approach: clip(team.title, 280) } }
      : mentor ? { label: clip(`Mentor request to ${mentor.name}`, 120), target: `Sent to ${mentor.name}, who can accept or decline it on Mentoring`,
        fields: { approach: `mentor:${mentor.id}`, message: input.message || clip(`I would like your guidance on ${input.interest || mentor.expertise}. Could we meet to talk about it?`, 500) },
        fieldLabels: { approach: "Mentor", message: "Message" }, fixed: { approach: clip(mentor.name, 280) } } : undefined;
    return {
      summary: input.approach && !draft ? "That team or mentor is not open to you right now. Choose another from the list."
        : `${plural(openings.length, "research opening")}, ${plural(open.length, "team")} with open places and ${plural(listings.length, "mentor")} you can approach.` +
        (words.length ? ` ${plural(found, "result")} match${found === 1 ? "es" : ""} your interests.` : "") + (draft ? " A request is ready for you to confirm." : ""),
      draft,
      sections: [
        { heading: "Research openings", empty: "No research openings are published for your department right now.",
          items: openings.map(({ row, found }) => ({ title: row.title,
            detail: `${row.department} · Led by ${row.lead} · ${closes(row.deadline, timezone)}${matchNote(found)} · ${clip(row.summary, 200)}`,
            href: "/careers", source: "Published research opening" })) },
        { heading: "Teams with open places", empty: "No research team has an open place right now.",
          items: open.map(({ row, found }) => ({ title: row.title, detail: `${row.size} of ${row.capacity} places taken${matchNote(found)}`, href: "/careers", source: "Open research team of an approved project" })) },
        { heading: "Teams you are in", empty: "You have not joined a research team.",
          items: joined.slice(0, 20).map(team => ({ title: team.title, detail: `${team.size} of ${team.capacity} places taken${team.closed ? " · Closed to new members" : ""}`, href: "/careers", source: "Your research team membership" })) },
        { heading: "Mentors who offer guidance", empty: "No faculty mentor listings are published right now.",
          items: listings.map(({ row, found }) => ({ title: row.name, detail: `${clip(row.expertise, 240)}${matchNote(found)}`, href: "/mentoring", source: "Mentor listing the teacher chose to publish" })) },
        { heading: "Your mentor requests", empty: "You have not sent a mentor request.",
          items: mentors.requests.map(row => ({ title: row.name, detail: `Request ${row.state}`, href: "/mentoring", source: "Your mentor contact requests" })) },
      ],
    };
  },
  async commit(scope, draft) {
    const value = approachValue.parse(draft.fields.approach);
    const target = value.slice(value.indexOf(":") + 1);
    // Existing domain services re-check the student's roster, the team's places and the mentor's published listing.
    if (value.startsWith("team:")) {
      await changeResearchTeam(scope, { operation: "join", project: target });
      return { entity: target, href: "/careers", message: "You joined the research team." };
    }
    const request = await changeMentorDiscovery(scope, { operation: "request", faculty: target, message: z.string().parse(draft.fields.message) });
    return { entity: request!, href: "/mentoring", message: "Mentor request sent. The teacher can accept or decline it." };
  },
});

// ---- AGST-013 Campus transport -------------------------------------------------------------------------------------
const weekdays = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const isoWeekday = (timezone: string) => weekdays.indexOf(new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: timezone }).format(new Date()));
const signal: Record<string, string> = { fresh: "Live position, updated in the last 30 seconds", recent: "Position from the last 90 seconds", "no-signal": "No bus position yet" };

const campusTransport = defineAgent({
  id: "AGST-013", key: "campus-transport", area: "campus", version: 1, mode: "deterministic", roles: ["student"],
  label: "Campus transport", purpose: "Shows your bus route and stop, today's service, where your bus is and any delay notices.",
  tools: [
    { name: "read_own_route_choice", domainService: "transportCatalog", permission: "Current student in a department with transport switched on" },
    { name: "read_own_active_trip", domainService: "studentActiveTrip", permission: "Rider on the trip, current student, active department" },
    { name: "read_own_trip_timeline", domainService: "studentTimeline", permission: "Rider on the trip, current student, active department" },
    { name: "list_own_delay_notices", domainService: "riderDisruptions", permission: "Notices addressed to the rider in the last 7 days" },
    { name: "list_own_replacement_buses", domainService: "riderReplacements", permission: "Replacement trips for disruptions the rider was told about" },
  ],
  maxToolCalls: 5,
  fields: [],
  input: z.object({}).strict(),
  async plan(context) {
    const { scope, timezone } = context;
    const catalog = await context.call("read_own_route_choice", () => transportCatalog(scope), value => value ? value.routes.length : 0);
    if (!catalog) return {
      summary: "Transport is not switched on for your department yet, so there is no bus service to show.",
      sections: [{ heading: "Your route and stop", items: [], empty: "Transport is not available for your department." }],
    };
    const choice = catalog.choice;
    const route = choice ? catalog.routes.find(item => item.id === choice.route_id) ?? null : null;
    const stop = choice && route ? route.stops.find(item => item.id === choice.stop_id) ?? null : null;
    const trip = await context.call("read_own_active_trip", () => studentActiveTrip(scope));
    const timeline = trip ? await context.call("read_own_trip_timeline", () => studentTimeline(scope)) : null;
    const notices = await context.call("list_own_delay_notices", () => riderDisruptions(scope));
    const replacements = await context.call("list_own_replacement_buses", () => riderReplacements(scope));
    const today = isoWeekday(timezone);
    const todays = route ? route.schedules.filter(item => item.day === today) : [];
    const pickup = timeline?.timeline.find(item => item.pickup) ?? null;
    const late = pickup?.delay && pickup.delay > 0 ? pickup.delay : null;
    const running: AgentItem[] = [];
    if (trip) {
      const expected = pickup?.expected
        ? `Expected at your stop around ${clock(pickup.expected, timezone)}${pickup.delay ? ` (${Math.abs(pickup.delay)} min ${pickup.delay > 0 ? "late" : "early"})` : ""}`
        : pickup?.passed ? "It has passed your stop" : `Scheduled at ${trip.stop} at ${wallTime(trip.scheduled_at)}`;
      running.push({ title: `${trip.route} bus is running`,
        detail: `${trip.vehicle} · ${expected} · ${signal[timeline?.state ?? "no-signal"] ?? signal["no-signal"]}${trip.mode === "simulated" ? " · Practice trip" : ""}`,
        href: "/transport", source: "Your active trip" });
    }
    running.push(...todays.slice(0, 20).map(item => ({ title: `Departs ${wallTime(item.departure)}`, detail: `${item.vehicle} · ${weekdays[item.day]} service`, href: "/transport", source: "Published route timetable" })));
    const unread = notices.filter(item => !item.read).length;
    return {
      summary: [
        route && stop ? `Your bus is ${route.code} to ${stop.label}.` : "You have not chosen a route and stop yet.",
        trip ? `A trip is running now${late ? `, about ${late} minutes late at your stop` : ""}.` : todays.length ? `${plural(todays.length, "departure")} today.` : "No service on your route today.",
        notices.length ? `${plural(notices.length, "transport notice")} this week${unread ? `, ${unread} unread` : ""}.` : "No delay notices this week.",
      ].join(" "),
      sections: [
        { heading: "Your route and stop", empty: "You have not chosen a route and stop yet. Choose one on the Transport page.",
          items: route && stop ? [{ title: `${route.code} · ${route.label}`,
            detail: `${route.direction === "inbound" ? "To college" : "From college"} · Your stop: ${stop.label}, about ${stop.offset} minutes after departure`, href: "/transport", source: "Your saved route and stop" }] : [] },
        { heading: "Today's service", empty: "No bus runs on your route today.", items: running },
        { heading: "Delay notices this week", empty: "No delay notices this week.",
          items: notices.slice(0, 10).map(item => ({ title: item.stage === "all_clear" ? "All clear" : `Update ${item.seq}`, detail: `${item.read ? "Read" : "Unread"} · ${clip(item.body, 400)}`,
            href: "/transport", source: "Notice from the transport office for your trip" })) },
        { heading: "Replacement buses", empty: "No replacement bus is assigned for you.",
          items: replacements.map(item => ({ title: `Replacement bus ${item.vehicle}`, detail: `Meet at ${item.stop}${item.expected ? ` around ${clock(item.expected, timezone)}` : ""}`,
            href: "/transport", source: "Replacement trip from the transport office" })) },
      ],
    };
  },
});

// ---- AGST-014 Club discovery ---------------------------------------------------------------------------------------
const joiningLabel: Record<string, string> = { open: "Open to join", approval: "Join on approval", invitation: "By invitation" };
const memberLabel: Record<string, string> = { active: "You are a member", requested: "Your request to join is waiting", invited: "You are invited",
  declined: "Your request was declined", ended: "You left this club" };

const clubDiscovery = defineAgent({
  id: "AGST-014", key: "club-discovery", area: "community", version: 1, mode: "deterministic", roles: ["student"],
  label: "Club discovery", purpose: "Finds recognized clubs that fit your interests and shows where you stand with each.",
  tools: [
    { name: "list_recognized_clubs", domainService: "clubs", permission: "Active clubs whose audience includes students; own proposals" },
    { name: "list_own_club_memberships", domainService: "ownClubMemberships", permission: "Own membership in clubs the student can see" },
    { name: "list_club_departments", domainService: "visibleClubDepartments", permission: "Department links of clubs the student can see" },
  ],
  maxToolCalls: 3,
  fields: [interestField, { name: "category", label: "Type of club", kind: "select", optionsFrom: "categories", help: "Leave empty for every type." }],
  input: z.object({ interest: interestInput, category: z.string().trim().regex(/^[a-z_-]{1,40}$/).optional() }).strict(),
  async options() {
    const { categories } = await catalogOptions();
    return { categories: categories.filter(item => item.id !== "faculty").map(item => ({ value: item.id, label: item.label })) };
  },
  async plan(context, input) {
    const { scope } = context;
    const words = interestWords(input.interest);
    const { recognized, proposals } = await context.call("list_recognized_clubs", () => clubs(scope, "", input.category ?? ""),
      value => value.recognized.length + value.proposals.length);
    const states = new Map((await context.call("list_own_club_memberships", () => ownClubMemberships(scope))).map(row => [row.club_id, row.state]));
    const departments = new Map((await context.call("list_club_departments", () => visibleClubDepartments(scope, recognized.map(club => club.id))))
      .map(row => [row.club_id, row.department]));
    const ranked = recognized.map(club => ({ club, found: matches(words, club.name, club.purpose, club.category, departments.get(club.id)) }))
      .sort((a, b) => b.found.length - a.found.length || a.club.name.localeCompare(b.club.name));
    const item = ({ club, found }: (typeof ranked)[number]): AgentItem => {
      const state = states.get(club.id);
      const department = departments.get(club.id);
      return { title: club.name,
        detail: `${state ? memberLabel[state] ?? state : "Not a member"} · ${club.category} · ${joiningLabel[club.joining] ?? club.joining}${department ? ` · ${department}` : ""}${matchNote(found)} · ${clip(club.purpose, 160)}`,
        href: `/clubverse/${club.id}`, source: "Recognized club in Clubverse" };
    };
    const mine = ranked.filter(entry => ["active", "requested", "invited"].includes(states.get(entry.club.id) ?? ""));
    const others = ranked.filter(entry => !mine.includes(entry));
    const fitting = words.length ? others.filter(entry => entry.found.length) : others;
    return {
      summary: `${plural(recognized.length, "recognized club")} you can browse; you are in or waiting on ${mine.length}.` +
        (words.length ? ` ${plural(fitting.length, "other club")} match${fitting.length === 1 ? "es" : ""} your interests.` : ""),
      sections: [
        { heading: "Your clubs", empty: "You are not in any club yet.", items: mine.slice(0, 30).map(item) },
        { heading: words.length ? "Clubs that match your interests" : "Clubs you can join",
          empty: words.length ? "No other club matches those words. Try different ones." : "No other recognized clubs are open to you.", items: fitting.slice(0, 20).map(item) },
        ...(words.length ? [{ heading: "Other recognized clubs", empty: "No other clubs.", items: others.filter(entry => !entry.found.length).slice(0, 15).map(item) }] : []),
        { heading: "Your club proposals", empty: "You have no club proposals in progress.",
          items: proposals.slice(0, 20).map(row => ({ title: row.name, detail: `Proposal ${row.state.replaceAll("_", " ")}${row.review_note ? ` · ${clip(row.review_note, 160)}` : ""}`,
            href: "/clubverse", source: "Your club proposal" })) },
      ],
    };
  },
});

// ---- AGST-015 Personal portfolio -----------------------------------------------------------------------------------
const portfolioKinds: Record<PortfolioEntry["source"], { heading: string; source: string }> = {
  certificate: { heading: "Certificates", source: "Certificate issued by the office" },
  milestone: { heading: "Project milestones", source: "Milestone evidence accepted by your teacher" },
  result: { heading: "Published results", source: "Result published by your teacher" },
  participation: { heading: "Sports", source: "Completed fixture you played in" },
};
const recordValue = z.string().trim().regex(/^(certificate|milestone|result|participation):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
// AGST-015: the orders the agent can propose. "kind" leads with what the office or a teacher issued.
const kindOrder: PortfolioEntry["source"][] = ["certificate", "result", "milestone", "participation"];
const orderings = { kind: "Certificates first, then results, milestones and sports", title: "Alphabetical by title" } as const;

const personalPortfolio = defineAgent({
  id: "AGST-015", key: "personal-portfolio", area: "student", version: 2, mode: "deterministic", roles: ["student"],
  label: "Personal portfolio", purpose: "Groups your verified achievements by kind and prepares one to add to your portfolio for you to confirm.",
  tools: [
    { name: "list_verified_records", domainService: "portfolioCandidates", permission: "Own issued certificates, accepted milestones, published results and completed fixtures" },
    { name: "list_own_certificates", domainService: "certificates", permission: "Own issued certificates" },
    { name: "list_outcome_evidence", domainService: "myOutcomeEvidence", permission: "Own evidence from published grades on current courses" },
  ],
  maxToolCalls: 3,
  fields: [{ name: "add", label: "Add to your portfolio", kind: "select", optionsFrom: "records", help: "Leave empty to only review your achievements." },
    { name: "order", label: "Reorder your portfolio", kind: "select", options: Object.entries(orderings).map(([value, label]) => ({ value, label })),
      help: "Leave empty to keep the saved order. Choose either an entry to add or a new order." }],
  input: z.object({ add: recordValue.optional(), order: z.enum(["kind", "title"]).optional() }).strict(),
  async options(scope: Scope) {
    if (scope.role !== "student") return { records: [] };
    return { records: (await portfolioCandidates(scope)).filter(row => !row.included).map(row => ({ value: `${row.source}:${row.source_id}`, label: clip(row.title, 80) })) };
  },
  async plan(context, input): Promise<AgentPreview> {
    const { scope, timezone } = context;
    const records = await context.call("list_verified_records", () => portfolioCandidates(scope));
    const issued = new Map((await context.call("list_own_certificates", () => certificates(scope))).filter(row => row.state === "issued").map(row => [row.id, row]));
    const outcomes = (await context.call("list_outcome_evidence", () => myOutcomeEvidence(scope))).filter(row => row.attained);
    const sections: AgentSection[] = (Object.keys(portfolioKinds) as PortfolioEntry["source"][]).map(kind => ({
      heading: portfolioKinds[kind].heading, empty: `No verified ${portfolioKinds[kind].heading.toLowerCase()} yet.`,
      items: records.filter(row => row.source === kind && (kind !== "certificate" || issued.has(row.source_id)))
        .sort((a, b) => Number(b.included) - Number(a.included) || a.title.localeCompare(b.title)).slice(0, 30)
        .map(row => {
          const certificate = kind === "certificate" ? issued.get(row.source_id) : undefined;
          return { title: certificate ? `${kindLabel[certificate.kind]} certificate` : row.title,
            detail: `${row.included ? "In your portfolio" : "Not in your portfolio yet"} · ${certificate?.issued_at ? `Issued ${when(certificate.issued_at, timezone)}` : row.detail}`,
            href: kind === "certificate" ? "/certificates" : "/profile", source: portfolioKinds[kind].source };
        }),
    }));
    sections.push({ heading: "Course outcomes you have attained", empty: "No attained course outcomes yet.",
      items: outcomes.slice(0, 20).map(row => ({ title: `${row.code} · ${row.course}`, detail: `${row.percent}% · ${clip(row.statement, 200)}`,
        href: "/outcomes", source: "Your published grades, mapped to course outcomes" })) });
    const saved = inSavedOrder(records);
    sections.unshift({ heading: "Your portfolio in its saved order", empty: "Nothing in your portfolio yet.",
      items: saved.slice(0, 30).map((row, index) => ({ title: `${index + 1}. ${row.title}`, detail: row.detail, href: "/profile", source: portfolioKinds[row.source].source })) });
    const included = saved.length;
    if (input.add && input.order) return { summary: "Choose either an entry to add or a new order, not both.", sections };
    if (input.order) {
      const proposed = [...saved].sort((a, b) => input.order === "title" ? a.title.localeCompare(b.title)
        : kindOrder.indexOf(a.source) - kindOrder.indexOf(b.source) || a.place! - b.place!);
      const unchanged = proposed.every((row, index) => row === saved[index]);
      return {
        summary: included < 2 ? "Your portfolio needs at least two entries to reorder." : unchanged ? "Your portfolio is already in this order."
          : `A new order for your ${included} portfolio entries is ready for you to confirm.`,
        sections: [{ heading: "Proposed order", items: proposed.slice(0, 30).map((row, index) => ({ title: `${index + 1}. ${row.title}`, detail: row.detail, href: "/profile", source: portfolioKinds[row.source].source })) }, ...sections],
        draft: included >= 2 && !unchanged ? { label: "Portfolio order", target: `Your portfolio on your profile, ${orderings[input.order].toLowerCase()}`,
          fields: { order: proposed.map(row => `${row.source}:${row.source_id}`).join(",") }, fieldLabels: { order: "New order" },
          fixed: { order: clip(proposed.map((row, index) => `${index + 1}. ${row.title}`).join("; "), 300) } } : undefined,
      };
    }
    const chosen = input.add ? records.find(row => `${row.source}:${row.source_id}` === input.add) ?? null : null;
    return {
      summary: input.add && !chosen ? "That record is not one of your verified records. Choose another."
        : chosen?.included ? `"${clip(chosen.title, 80)}" is already in your portfolio.`
          : `${plural(records.length, "verified record")}, ${included} in your portfolio, and ${plural(outcomes.length, "attained course outcome")}.${chosen ? " One entry is ready for you to confirm." : ""}`,
      sections,
      draft: chosen && !chosen.included ? { label: clip(`Portfolio entry: ${chosen.title}`, 120),
        target: "Added to the portfolio on your profile, shown according to your profile visibility",
        fields: { record: `${chosen.source}:${chosen.source_id}` }, fieldLabels: { record: "Verified record" }, fixed: { record: clip(chosen.title, 280) } } : undefined,
    };
  },
  async commit(scope, draft) {
    if ("order" in draft.fields) {
      // The service re-checks that the order lists exactly the caller's current portfolio entries.
      // shortcut: the draft field holds at most 8000 characters (about 160 entries); page the order if portfolios grow past that.
      const order = z.string().max(8000).parse(draft.fields.order).split(",").map(key => recordValue.parse(key));
      await orderPortfolio(scope, { order });
      return { entity: order[0].split(":")[1], href: "/profile", message: "Portfolio order saved." };
    }
    const [source, id] = recordValue.parse(draft.fields.record).split(":");
    // The service re-checks that the record is the caller's own verified record before saving.
    await setPortfolioItem(scope, { source, id, include: true });
    return { entity: id, href: "/profile", message: "Added to your portfolio." };
  },
});

export const studentCampusAgents: CatalogAgent[] = [opportunityRadar, scholarshipAssistant, projectDiscovery, campusTransport, clubDiscovery, personalPortfolio];
