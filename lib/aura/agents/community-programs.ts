import { wallTime } from "../../time-format";
import { z } from "zod";
import { WorkflowError } from "../../assignments";
import { eligibility, myApplications } from "../../careers";
import { clubDepartment } from "../../club-departments";
import { eventExtras } from "../../club-events";
import { clubNotices } from "../../club-notices";
import { clubTasks, type ClubTask } from "../../club-tasks";
import { clubs, clubView, officerClubs, upcomingEvents } from "../../club-views";
import { changeClub } from "../../clubverse";
import { opportunities } from "../../opportunities";
import type { Scope } from "../../scope";
import { sportsOverview } from "../../sports";
import {
  count, defineAgent, formatDate, formatDateTime, localDate, localDateTime, optionalText, plural, text,
  type AgentTool, type CatalogAgent, type FieldOption, type PreviewItem, type PreviewSection, type Tone,
} from "./types";

// AURA catalog · community programmes (AGCM-009 to AGCM-015): competitions, sports and club continuity. Every read goes
// through an existing access-checked domain reader; the only write saves one private club event draft after confirmation.

const unavailable = () => new WorkflowError("This AURA agent is unavailable in this workspace.");
const zone = "Asia/Kolkata";
const DAY = 86_400_000;
const localDay = (value: Date) => value.toLocaleDateString("sv-SE", { timeZone: zone });
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const atLocal = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const words = (value: string) => value.replace(/_/g, " ");
const eventState: Record<string, string> = {
  draft: "draft", pending_approval: "waiting for approval", approved: "approved", published: "published", registration_open: "registration open",
  registration_closed: "registration closed", in_progress: "in progress", completed: "completed", cancelled: "cancelled",
};

// ---------------------------------------------------------------------------------------------------------------------
// Club tools shared by AGCM-012 to AGCM-015. Each wraps an existing CLUBVERSE reader with its own access checks.

type OfficerClub = Awaited<ReturnType<typeof officerClubs>>[number];
const readOfficerClubs: AgentTool<OfficerClub[]> = {
  name: "read_officer_clubs", domainService: "officerClubs", permission: "Active member with a current lead or officer grant",
  run: ({ scope }) => officerClubs(scope),
};
const readClubTasks: AgentTool<ClubTask[]> = {
  name: "read_club_tasks", domainService: "clubTasks", permission: "Active member of an active club",
  run: ({ scope }, club) => clubTasks(scope, z.uuid().parse(club)),
};
type ClubPage = NonNullable<Awaited<ReturnType<typeof clubView>>>;
const readClub: AgentTool<ClubPage | null> = {
  name: "read_club", domainService: "clubView", permission: "Club page access; officer and lead sections follow the club grants",
  run: ({ scope }, club) => clubView(scope, z.uuid().parse(club)), count: page => (page ? 1 : 0),
};
const clubOptions = async (scope: Scope): Promise<FieldOption[]> =>
  ["student", "faculty"].includes(scope.role) ? (await officerClubs(scope)).map(club => ({ value: club.id, label: club.name })) : [];
const clubField = { name: "club", label: "Club", type: "select" as const, required: true, hint: "A club where you are a lead or officer.", options: clubOptions };

/** The caller holds a current lead or officer grant in the club (the same rule the club's own officer actions use). */
async function requireOfficer(scope: Scope, club: string) {
  if (!(await officerClubs(scope)).some(row => row.id === club)) throw new WorkflowError("Only a current lead or officer of this club can use this agent.");
}

// ---------------------------------------------------------------------------------------------------------------------
// AGCM-009: competition and hackathon entry checklists.

type Listing = Awaited<ReturnType<typeof opportunities>>["rows"][number];
const readCompetitions: AgentTool<Awaited<ReturnType<typeof opportunities>>> = {
  name: "read_open_competitions", domainService: "opportunities", permission: "Current student or office membership",
  run: ({ scope }, search) => opportunities(scope, { kind: "competition", query: z.string().max(120).parse(search ?? ""), page: 1 }), count: result => result.rows.length,
};
const readHackathons: AgentTool<Awaited<ReturnType<typeof opportunities>>> = {
  name: "read_open_hackathons", domainService: "opportunities", permission: "Current student or office membership",
  run: ({ scope }, search) => opportunities(scope, { kind: "hackathon", query: z.string().max(120).parse(search ?? ""), page: 1 }), count: result => result.rows.length,
};
const readApplications: AgentTool<Awaited<ReturnType<typeof myApplications>>> = {
  name: "read_my_applications", domainService: "myApplications", permission: "The student's own tracked applications",
  run: ({ scope }) => myApplications(scope),
};
const readEligibility: AgentTool<{ id: string; result: Awaited<ReturnType<typeof eligibility>> }[]> = {
  name: "check_entry_requirements", domainService: "eligibility", permission: "The student's own enrolment against each listing",
  run: ({ scope }, ids) => Promise.all(z.array(z.uuid()).max(40).parse(ids).map(async id => ({ id, result: await eligibility(scope, id) }))),
};

/** Documents a listing's eligibility text commonly asks for, matched by keyword. */
const documentKinds: { name: string; pattern: RegExp }[] = [
  { name: "Resume or CV", pattern: /\b(resume|résumé|cv|curriculum vitae)\b/i },
  { name: "College ID card", pattern: /\b(student|college|institute)\s+id\b|\bid card\b/i },
  { name: "Abstract or proposal", pattern: /\b(abstract|proposal|synopsis)\b/i },
  { name: "Presentation or pitch deck", pattern: /\b(presentation|slides|pitch deck|ppt)\b/i },
  { name: "Demo video", pattern: /\b(video|demo recording)\b/i },
  { name: "Code repository link", pattern: /\b(github|gitlab|repository|repo)\b/i },
  { name: "Consent or permission letter", pattern: /\b(consent|noc|no objection|permission letter)\b/i },
  { name: "Bonafide certificate", pattern: /\bbonafide\b/i },
  { name: "Mark sheet or transcript", pattern: /\b(transcript|mark ?sheet|grade card)\b/i },
  { name: "Portfolio", pattern: /\bportfolio\b/i },
];

/** Team size from the eligibility text: "teams of 2 to 4", "2-4 members", "up to 5 members", "individual". */
export function teamSize(eligibilityText: string): { min: number; max: number } | null {
  const range = eligibilityText.match(/\bteams?\s+of\s+(\d{1,2})(?:\s*(?:to|-|–|or)\s*(\d{1,2}))?/i)
    ?? eligibilityText.match(/\b(\d{1,2})\s*(?:to|-|–)\s*(\d{1,2})\s+(?:members|students|participants|people)\b/i);
  if (range) {
    const a = Number(range[1]), b = Number(range[2] ?? range[1]);
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  const upTo = eligibilityText.match(/\bup to\s+(\d{1,2})\s+(?:members|students|participants|people)\b/i);
  if (upTo) return { min: 1, max: Number(upTo[1]) };
  if (/\b(individual|solo)\b/i.test(eligibilityText)) return { min: 1, max: 1 };
  return null;
}

export const competitionChecklist = defineAgent({
  id: "aura.community.competition-checklist", registryId: "AGCM-009", area: "community", version: 1,
  label: "Competition entry checklist",
  description: "List open competitions and hackathons with a checklist for each: deadline, team size, documents and what your team still lacks.",
  roles: ["student", "admin"], generation: "deterministic",
  input: z.object({
    kind: z.enum(["all", "competition", "hackathon"]).default("all"),
    search: optionalText(120),
    team: count(1, 20).optional(),
    ready: optionalText(300),
  }).strict(),
  fields: [
    { name: "kind", label: "Show", type: "select", options: [{ value: "all", label: "Competitions and hackathons" }, { value: "competition", label: "Competitions only" },
      { value: "hackathon", label: "Hackathons only" }] },
    { name: "search", label: "Words to look for", type: "text", max: 120, hint: "Optional, for example robotics or design." },
    { name: "team", label: "People in your team", type: "number", min: 1, max: 20, hint: "Optional. Used to check team-size rules." },
    { name: "ready", label: "Documents you already have", type: "text", max: 300, hint: "Optional, for example resume, college ID, abstract." },
  ],
  tools: [readCompetitions, readHackathons, readApplications, readEligibility], maxToolCalls: 4,
  async prepare({ call, query, scope, now }, input) {
    const [competitions, hackathons] = await Promise.all([
      input.kind === "hackathon" ? null : call(readCompetitions, input.search ?? ""),
      input.kind === "competition" ? null : call(readHackathons, input.search ?? ""),
    ]);
    const listings: Listing[] = [...(competitions?.rows ?? []), ...(hackathons?.rows ?? [])]
      .filter(row => row.status === "Open").sort((a, b) => a.deadline.localeCompare(b.deadline) || a.title.localeCompare(b.title)).slice(0, 20);
    const student = scope.role === "student";
    const [applications, checks] = student && listings.length
      ? await Promise.all([call(readApplications), call(readEligibility, listings.map(row => row.id))])
      : [[], []];
    const tracked = new Map(applications.map(row => [row.listing_id, row]));
    const requirement = new Map(checks.map(row => [row.id, row.result]));
    const ready = new Set(documentKinds.filter(kind => input.ready && kind.pattern.test(input.ready)).map(kind => kind.name));
    const today = localDay(now);

    let blocked = 0;
    const sections = listings.map(row => {
      const left = daysBetween(today, row.deadline);
      const gaps: string[] = [];
      const items: PreviewItem[] = [{ title: "Deadline", detail: `${formatDate(row.deadline)} · ${left === 0 ? "today" : `${plural(left, "day")} left`}`,
        tone: left <= 7 ? "attention" : "ok" }];
      if (left <= 7) gaps.push("the deadline is within a week");
      const size = teamSize(row.eligibility);
      if (!size) items.push({ title: "Team size", detail: "The listing does not state a team size. Check the organiser's page.", tone: "info" });
      else {
        const rule = size.min === size.max ? (size.max === 1 ? "individual entry" : `exactly ${size.max} people`) : `${size.min} to ${size.max} people`;
        if (input.team === undefined) items.push({ title: "Team size", detail: `Needs ${rule}.`, tone: "info" });
        else if (input.team < size.min) {
          gaps.push(plural(size.min - input.team, "more member"));
          items.push({ title: "Team size", detail: `Needs ${rule}; your team has ${input.team}, so add ${plural(size.min - input.team, "member")}.`, tone: "attention" });
        } else if (input.team > size.max) {
          gaps.push(`${input.team - size.max} fewer in the team`);
          items.push({ title: "Team size", detail: `Needs ${rule}; your team has ${input.team}, which is ${input.team - size.max} too many.`, tone: "attention" });
        } else items.push({ title: "Team size", detail: `Needs ${rule}; your team of ${input.team} fits.`, tone: "ok" });
      }
      const documents = documentKinds.filter(kind => kind.pattern.test(row.eligibility)).map(kind => kind.name);
      const missing = documents.filter(name => !ready.has(name));
      gaps.push(...missing.map(name => name.toLowerCase()));
      items.push(documents.length
        ? { title: "Documents", tone: missing.length ? "attention" : "ok",
          detail: missing.length ? `Still needed: ${missing.join(", ")}.${documents.length > missing.length ? ` Ready: ${documents.filter(d => ready.has(d)).join(", ")}.` : ""}` : `All ready: ${documents.join(", ")}.` }
        : { title: "Documents", detail: "The listing names no documents. Check the organiser's page for the entry form.", tone: "info" });
      if (student) {
        const check = requirement.get(row.id);
        if (check) {
          items.push({ title: "Who can enter", detail: check.explanation, tone: check.eligible ? "ok" : "attention" });
          if (!check.eligible) gaps.push("the course requirement");
        }
        const application = tracked.get(row.id);
        if (!application) {
          gaps.push("saving it to your applications");
          items.push({ title: "Your entry", detail: "Not saved yet. Save it in Careers to track your entry.", href: `/careers?${query}`, tone: "attention" });
        } else if (application.state === "saved") {
          gaps.push(application.statement ? "submitting your entry" : "an entry statement");
          items.push({ title: "Your entry", detail: application.statement ? "Statement written, not submitted yet." : "Saved, but no statement written yet.", href: `/careers?${query}`, tone: "attention" });
        } else items.push({ title: "Your entry", detail: `Entry ${words(application.state)}.`, href: `/careers?${query}`, tone: application.state === "withdrawn" ? "info" : "ok" });
      } else items.push({ title: "Department", detail: row.department ? `Limited to students taking a ${row.department} course.` : "Open to all current students.", tone: "info" });
      items.push({ title: "What is still missing", detail: gaps.length ? clip(gaps.join("; "), 590) : "Nothing found from these records.", tone: gaps.length ? "attention" : "ok" });
      if (gaps.length) blocked++;
      return { heading: clip(`${row.title} · ${row.sponsor} (${row.kind})`, 120), items };
    });

    const more = (competitions?.more ?? false) || (hackathons?.more ?? false) || listings.length === 20;
    return {
      summary: listings.length
        ? `${plural(listings.length, "open listing")}, nearest deadline ${formatDate(listings[0].deadline)}; ${blocked} still ${blocked === 1 ? "has" : "have"} something missing.`
        : "No open competition or hackathon matches right now.",
      sections: sections.length ? sections.slice(0, 7)
        : [{ heading: "Open listings", items: [], empty: "No open competition or hackathon matches. Check the opportunities directory later." }],
      sources: ["Verified opportunity listings", ...(student ? ["Your saved applications", "Your current enrolment"] : [])],
      assumptions: [
        "Team size and documents are read from each listing's eligibility text; the organiser's own page has the final rules.",
        ...(input.ready ? [`Documents you said you have: ${clip(input.ready, 200)}.`] : []),
        ...(more || sections.length > 7 ? ["Only the nearest deadlines are shown. Narrow the search to see others."] : []),
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGCM-010: round-robin fixtures (circle method) and standings from recorded results.

type Sports = Awaited<ReturnType<typeof sportsOverview>>;
const readSports: AgentTool<Sports> = {
  name: "read_sports_records", domainService: "sportsOverview", permission: "Active institution membership; squad details follow the team and office grants",
  run: ({ scope }) => sportsOverview(scope), count: result => result.teams.length + result.fixtures.length,
};

export type Pairing = { round: number; home: string; away: string };
/** Circle method: fix the first team and rotate the rest; a rest slot pads an odd field. Each pair meets once per leg. */
export function roundRobin(teams: string[], legs: 1 | 2 = 1): Pairing[][] {
  const field: (string | null)[] = [...teams];
  if (field.length % 2) field.push(null);
  const n = field.length, rounds: Pairing[][] = [];
  let order = [...field];
  for (let r = 0; r < n - 1; r++) {
    const matches: Pairing[] = [];
    for (let i = 0; i < n / 2; i++) {
      const a = order[i], b = order[n - 1 - i];
      if (a === null || b === null) continue;
      const swap = i === 0 && r % 2 === 1;
      matches.push({ round: r + 1, home: swap ? b : a, away: swap ? a : b });
    }
    rounds.push(matches);
    order = [order[0], order[n - 1], ...order.slice(1, n - 1)];
  }
  if (legs === 2) {
    const first = rounds.length;
    rounds.push(...rounds.slice(0, first).map((matches, r) => matches.map(m => ({ round: first + r + 1, home: m.away, away: m.home }))));
  }
  return rounds;
}

async function requireOrganiser(scope: Scope) {
  if (scope.role === "admin") return;
  if (!(await sportsOverview(scope)).teams.some(team => team.coach_id === scope.account))
    throw new WorkflowError("Only the sports office or a team coach can prepare fixtures.");
}

export const tournamentPlanner = defineAgent({
  id: "aura.community.tournament-fixtures", registryId: "AGCM-010", area: "community", version: 1,
  label: "Tournament fixtures and standings",
  description: "Prepare a round-robin fixture list for a tournament's entries or for teams you type, with standings from recorded results.",
  roles: ["admin", "faculty", "hod"], generation: "deterministic",
  input: z.object({
    tournament: z.uuid().optional(),
    teams: optionalText(1200),
    legs: z.enum(["1", "2"]).default("1"),
    start: localDate.optional(),
    gap: count(1, 14).default(7),
    organiser: z.enum(["office", "coach"]).optional(),
  }).strict().refine(value => !!value.tournament !== !!value.teams, { message: "Choose a tournament or type the teams, not both." }),
  fields: [
    // Offered only to the sports office and to team coaches, so others see that there is nothing to prepare; the save path still checks.
    { name: "organiser", label: "Preparing as", type: "select", required: true, options: async scope => scope.role === "admin"
      ? [{ value: "office", label: "The sports office" }]
      : (await sportsOverview(scope)).teams.some(team => team.coach_id === scope.account) ? [{ value: "coach", label: "A team coach" }] : [] },
    { name: "tournament", label: "Tournament", type: "select", hint: "Uses the teams entered in it.", options: async scope =>
      (await sportsOverview(scope)).tournaments.map(t => ({ value: t.id, label: `${t.name} (${t.sport})` })) },
    { name: "teams", label: "Or type the teams", type: "textarea", max: 1200, hint: "One team per line, 2 to 20 teams.", example: "Team A\nTeam B\nTeam C\nTeam D" },
    { name: "legs", label: "Each pair meets", type: "select", options: [{ value: "1", label: "Once" }, { value: "2", label: "Twice (home and away)" }] },
    { name: "start", label: "First round on", type: "date", hint: "Optional. Spaces the rounds from this date." },
    { name: "gap", label: "Days between rounds", type: "number", min: 1, max: 14 },
  ],
  tools: [readSports], maxToolCalls: 1,
  authorize: scope => requireOrganiser(scope),
  async prepare({ call, query }, input) {
    let names: string[], tournamentName = "the typed teams";
    const recorded = new Map<string, string>();
    let standings: Sports["standings"] = [];
    if (input.tournament) {
      const sports = await call(readSports);
      const tournament = sports.tournaments.find(t => t.id === input.tournament);
      if (!tournament) throw new WorkflowError("Choose a tournament of this college.");
      tournamentName = tournament.name;
      names = tournament.entries.map(entry => entry.name);
      for (const f of sports.fixtures.filter(row => row.tournament_id === tournament.id)) {
        const key = [f.home, f.away].sort().join("\u0000");
        const note = f.state === "completed" ? `played: ${f.home} ${f.home_score}–${f.away_score} ${f.away}` : `already scheduled for ${formatDateTime(f.starts_at)} at ${f.venue}`;
        recorded.set(key, recorded.has(key) ? `${recorded.get(key)}; ${note}` : note);
      }
      standings = sports.standings.filter(row => row.tournament_id === tournament.id);
    } else {
      names = [...new Set((input.teams ?? "").split(/\r?\n|,/).map(name => clip(name.trim(), 80)).filter(Boolean))];
    }
    if (names.length < 2) throw new WorkflowError("A round robin needs at least two teams.");
    if (names.length > 20) throw new WorkflowError("Use at most 20 teams for one round robin.");
    const rounds = roundRobin(names, input.legs === "2" ? 2 : 1);
    const matches = rounds.flat().length;
    const odd = names.length % 2 === 1;
    const dated = (round: number) => (input.start ? formatDate(addDays(input.start, (round - 1) * input.gap)) : null);
    const sections = rounds.slice(0, 5).map((round, r) => {
      const resting = odd ? names.find(name => !round.some(m => m.home === name || m.away === name)) : undefined;
      const items: PreviewItem[] = round.map(m => {
        const note = recorded.get([m.home, m.away].sort().join("\u0000"));
        return { title: `${m.home} vs ${m.away}`, detail: note ? clip(note, 590) : "Not scheduled yet. The sports office books the venue and official.",
          tone: note ? "ok" as const : "info" as const, ...(input.tournament ? { href: `/sports?${query}` } : {}) };
      });
      if (resting) items.push({ title: `${resting} rests`, detail: "No match this round.", tone: "info" });
      const day = dated(r + 1);
      return { heading: `Round ${r + 1}${day ? ` · ${day}` : ""}`, items } as PreviewSection;
    });
    if (rounds.length > 5) sections.push({ heading: `Rounds 6 to ${rounds.length}`, items: rounds.slice(5).flat().slice(0, 40).map(m => ({
      title: `Round ${m.round}: ${m.home} vs ${m.away}`, detail: dated(m.round) ?? "Date to be set", tone: "info" as const })) });
    if (input.tournament) sections.push({ heading: "Standings from recorded results", empty: "No team is entered yet.",
      items: standings.slice(0, 40).map((row, index) => ({ title: `${index + 1}. ${row.team} · ${plural(row.points, "point")}`,
        detail: `Played ${row.played}: won ${row.won}, drawn ${row.drawn}, lost ${row.lost} · scored ${row.scored}, conceded ${row.conceded}`,
        tone: index === 0 && row.played ? "ok" as const : "info" as const })) });
    return {
      summary: `${plural(names.length, "team")} in ${tournamentName}: ${plural(rounds.length, "round")} and ${plural(matches, "match", "matches")}${odd ? ", with one team resting each round" : ""}.`,
      sections,
      sources: input.tournament ? ["Tournament entries", "Scheduled and completed fixtures", "Standings from completed fixtures"] : ["Teams you typed"],
      assumptions: [
        "Each pair meets once per leg; home and away alternate for the first listed team.",
        ...(input.tournament ? ["Standings give three points for a win and one for a draw, from completed fixtures only."] : []),
        "This is a plan only. The sports office schedules each fixture with a venue and an official.",
        ...(input.start ? [`Rounds are ${plural(input.gap, "day")} apart from ${formatDate(input.start)}.`] : []),
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGCM-011: a weekly training plan for the coach to review.

type Level = "beginner" | "intermediate" | "advanced";
const splits: Record<Level | "light", [number, number, number]> = {
  beginner: [20, 15, 15], intermediate: [15, 25, 15], advanced: [15, 30, 15], light: [20, 10, 20],
};
/** Minutes per block (warm-up, conditioning, cool-down shares rounded to 5); the skill block takes the rest so the total is exact. */
export function blockMinutes(total: number, level: Level | "light") {
  const [warmup, conditioning, cooldown] = splits[level].map(share => Math.max(5, Math.round((total * share) / 500) * 5));
  return { warmup, skill: total - warmup - conditioning - cooldown, conditioning, cooldown };
}
const drills: { match: RegExp; skills: string[]; conditioning: string[] }[] = [
  { match: /football|soccer|futsal/i, skills: ["Passing triangles and first touch", "Small-sided games, 4 v 4", "Finishing from crosses", "Defensive shape and pressing"], conditioning: ["Shuttle runs", "Interval sprints", "Agility ladder"] },
  { match: /cricket/i, skills: ["Batting against throwdowns", "Bowling line and length", "Catching and ground fielding", "Running between wickets"], conditioning: ["Short sprints", "Core stability circuit", "Shoulder care band work"] },
  { match: /basketball/i, skills: ["Ball handling and lay-ups", "Shooting form and free throws", "Pick and roll", "Man-to-man defence"], conditioning: ["Court sprints", "Defensive slides", "Jump circuit"] },
  { match: /volleyball|throwball/i, skills: ["Passing and setting", "Serving accuracy", "Spiking approach", "Blocking and court cover"], conditioning: ["Jump training", "Lateral shuffles", "Core circuit"] },
  { match: /badminton|tennis|squash/i, skills: ["Footwork patterns", "Clears and drops", "Net play", "Serve and return"], conditioning: ["Shadow court movement", "Interval skipping", "Lunges and core"] },
  { match: /kabaddi|kho/i, skills: ["Raiding footwork", "Chain tackles", "Escape and touch drills", "Team defence formations"], conditioning: ["Explosive starts", "Partner resistance", "Core and grip strength"] },
  { match: /hockey/i, skills: ["Dribbling and stick control", "Push and hit passing", "Penalty corners", "Marking and tackling"], conditioning: ["Interval running", "Agility cones", "Lower-body strength"] },
  { match: /athletic|running|sprint|track/i, skills: ["Running drills and technique", "Starts and acceleration", "Pace work", "Event-specific technique"], conditioning: ["Tempo runs", "Plyometrics", "Strength circuit"] },
];
const generic = { skills: ["Core technique practice", "Game-situation drills", "Team tactics", "Skill games"], conditioning: ["Interval runs", "Agility circuit", "Body-weight strength"] };
const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Weekday names to day numbers (0 = Sunday), ordered Monday first. */
export function parseDays(value: string) {
  const picked = new Set<number>();
  for (const token of value.toLowerCase().split(/[\s,;/]+/).filter(Boolean)) {
    const index = token.length >= 3 ? weekdays.findIndex(day => token.startsWith(day)) : -1;
    if (index < 0) throw new WorkflowError("Write training days as weekday names, for example Mon, Wed, Fri.");
    picked.add(index);
  }
  if (!picked.size || picked.size > 6) throw new WorkflowError("Choose one to six training days, keeping at least one rest day.");
  return [...picked].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
}

const coachedTeam = async (scope: Scope, team: string) =>
  (await sportsOverview(scope)).teams.find(row => row.id === team && row.coach_id === scope.account && ["faculty", "hod"].includes(scope.role));

export const trainingPlanner = defineAgent({
  id: "aura.community.training-plan", registryId: "AGCM-011", area: "community", version: 1,
  label: "Training week plan",
  description: "Prepare a week of training sessions (warm-up, skill, conditioning, cool-down) for a team you coach, for you to review.",
  roles: ["faculty", "hod"], generation: "deterministic",
  input: z.object({
    team: z.uuid(),
    level: z.enum(["beginner", "intermediate", "advanced"]).default("intermediate"),
    days: text(60),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 16:30."),
    minutes: count(30, 180).default(90),
    week: localDate,
  }).strict(),
  fields: [
    { name: "team", label: "Team", type: "select", required: true, hint: "A team you coach.", options: async scope =>
      (await sportsOverview(scope)).teams.filter(t => t.coach_id === scope.account).map(t => ({ value: t.id, label: `${t.name} (${t.sport})` })) },
    { name: "level", label: "Squad level", type: "select", options: [{ value: "beginner", label: "Beginner" }, { value: "intermediate", label: "Intermediate" }, { value: "advanced", label: "Advanced" }] },
    { name: "days", label: "Training days", type: "text", required: true, max: 60, placeholder: "Mon, Wed, Fri" },
    { name: "time", label: "Start time", type: "text", required: true, placeholder: "16:30", example: "16:30" },
    { name: "minutes", label: "Minutes per session", type: "number", min: 30, max: 180 },
    { name: "week", label: "Week starting", type: "date", required: true },
  ],
  tools: [readSports], maxToolCalls: 1,
  async authorize(scope, input) {
    if (!(await coachedTeam(scope, input.team))) throw new WorkflowError("Only the team's coach can prepare its training plan.");
  },
  async prepare({ call, query, scope }, input) {
    const days = parseDays(input.days);
    const sports = await call(readSports);
    const team = sports.teams.find(t => t.id === input.team && t.coach_id === scope.account);
    if (!team) throw unavailable();
    const library = drills.find(d => d.match.test(team.sport)) ?? generic;
    const monday = addDays(input.week, -((new Date(`${input.week}T00:00:00Z`).getUTCDay() + 6) % 7));
    const matches = sports.fixtures.filter(f => f.state === "scheduled" && (f.home_team_id === team.id || f.away_team_id === team.id));
    const matchDays = new Map(matches.map(f => [localDay(new Date(f.starts_at)), f]));
    let total = 0, clashes = 0;
    const sessions: PreviewItem[] = days.map((weekday, index) => {
      const day = addDays(monday, (weekday + 6) % 7);
      const starts = atLocal(day, input.time), ends = new Date(starts.getTime() + input.minutes * 60_000);
      const booked = team.training.find(s => new Date(s.starts_at) < ends && new Date(s.ends_at) > starts);
      const match = matchDays.get(day), eve = matchDays.get(addDays(day, 1));
      const backToBack = index > 0 && (days[index - 1] + 1) % 7 === weekday;
      const kind: Level | "light" = eve || backToBack ? "light" : input.level;
      const b = blockMinutes(input.minutes, kind);
      total += input.minutes;
      const notes: string[] = [];
      if (booked) { clashes++; notes.push(`overlaps a session already booked at ${booked.venue}`); }
      if (match) { clashes++; notes.push(`match day (${match.home} vs ${match.away}), so consider moving it`); }
      if (eve) notes.push("day before a match, so kept light");
      else if (backToBack) notes.push("follows a training day, so kept light");
      const skill = library.skills[index % library.skills.length];
      const conditioning = kind === "light" ? "Easy activation and mobility" : library.conditioning[index % library.conditioning.length];
      return {
        title: `${dayNames[weekday]} ${formatDate(day)} · ${wallTime(input.time)}, ${input.minutes} minutes`,
        detail: clip(`Warm-up ${b.warmup} min: easy jog and dynamic stretches · Skill ${b.skill} min: ${skill} · Conditioning ${b.conditioning} min: ${conditioning} · Cool-down ${b.cooldown} min: walk and static stretches${notes.length ? ` · Note: ${notes.join("; ")}` : ""}`, 590),
        tone: (booked || match ? "attention" : "info") as Tone,
      };
    });
    return {
      summary: `For coach review: ${plural(sessions.length, "session")} for ${team.name} in the week of ${formatDate(monday)}, ${total} minutes in all${clashes ? `, ${plural(clashes, "clash", "clashes")} to check` : ""}.`,
      sections: [
        { heading: "Sessions for coach review", items: sessions },
        { heading: "Already on the team calendar", empty: "No upcoming training or match is recorded for this team.",
          items: [...team.training.slice(0, 20).map(s => ({ title: `Training at ${s.venue}`, detail: formatDateTime(s.starts_at), href: `/sports?${query}`, tone: "info" as const })),
            ...matches.slice(0, 20).map(f => ({ title: `${f.home} vs ${f.away}`, detail: `${formatDateTime(f.starts_at)} at ${f.venue}`, href: `/sports?${query}`, tone: "info" as const }))] },
      ],
      sources: ["Your team's training sessions", "The team's fixtures"],
      assumptions: [
        `Planned for a ${input.level} squad of ${plural(team.selected, "selected player")}; the drills are standard ${team.sport.toLowerCase()} practice for you to adjust.`,
        "Sessions the day before a match or right after another training day are kept light.",
        "Nothing is booked. Add the sessions you keep, with a venue, on the sports page.",
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGCM-012: club tasks grouped into milestones (one milestone per meeting's decisions).

export type Milestone = { decided_on: string; tasks: ClubTask[]; done: number; overdue: number; risk: number; next: ClubTask | null;
  status: "overdue" | "at risk" | "on track" | "done" };
export function milestones(tasks: ClubTask[], today: string, riskDays: number): Milestone[] {
  const groups = new Map<string, ClubTask[]>();
  for (const task of tasks) groups.set(task.decided_on, [...(groups.get(task.decided_on) ?? []), task]);
  const rank = { overdue: 0, "at risk": 1, "on track": 2, done: 3 } as const;
  return [...groups.entries()].map(([decided_on, list]) => {
    const open = list.filter(t => !t.done).sort((a, b) => a.due_on.localeCompare(b.due_on));
    const overdue = open.filter(t => t.overdue).length;
    const risk = open.filter(t => !t.overdue && daysBetween(today, t.due_on) <= riskDays).length;
    const status: Milestone["status"] = !open.length ? "done" : overdue ? "overdue" : risk ? "at risk" : "on track";
    return { decided_on, tasks: list, done: list.length - open.length, overdue, risk, next: open[0] ?? null, status };
  }).sort((a, b) => rank[a.status] - rank[b.status] || (a.next?.due_on ?? "9").localeCompare(b.next?.due_on ?? "9") || a.decided_on.localeCompare(b.decided_on));
}

export const clubMilestones = defineAgent({
  id: "aura.community.club-milestones", registryId: "AGCM-012", area: "community", version: 1,
  label: "Club project milestones",
  description: "Group your club's tasks by the meeting that decided them and show which milestones are done, overdue or at risk, with the next due dates.",
  roles: ["student", "faculty"], generation: "deterministic",
  input: z.object({ club: z.uuid(), within: count(1, 30).default(7), keyword: optionalText(60) }).strict(),
  fields: [clubField,
    { name: "within", label: "At risk when due within (days)", type: "number", min: 1, max: 30 },
    { name: "keyword", label: "Only tasks mentioning", type: "text", max: 60, hint: "Optional, for example a project name." }],
  tools: [readOfficerClubs, readClubTasks], maxToolCalls: 2,
  authorize: (scope, input) => requireOfficer(scope, input.club),
  async prepare({ call, query, now }, input) {
    const [mine, all] = await Promise.all([call(readOfficerClubs), call(readClubTasks, input.club)]);
    const club = mine.find(row => row.id === input.club);
    if (!club) throw unavailable();
    const needle = input.keyword?.toLowerCase();
    const tasks = needle ? all.filter(t => t.decision.toLowerCase().includes(needle)) : all;
    const today = localDay(now);
    const groups = milestones(tasks, today, input.within);
    const open = tasks.filter(t => !t.done);
    const overdue = open.filter(t => t.overdue);
    const soon = open.filter(t => !t.overdue && daysBetween(today, t.due_on) <= input.within);
    const href = `/clubverse/${club.id}?${query}`;
    const owners = new Map<string, ClubTask[]>();
    for (const task of open) owners.set(task.owner, [...(owners.get(task.owner) ?? []), task]);
    const toneOf: Record<Milestone["status"], Tone> = { overdue: "attention", "at risk": "attention", "on track": "info", done: "ok" };
    const tally = (status: Milestone["status"]) => groups.filter(g => g.status === status).length;
    return {
      summary: `${club.name}: ${plural(groups.length, "milestone")}, ${tally("done")} done, ${tally("overdue")} overdue and ${tally("at risk")} at risk; ${plural(open.length, "open task")}.`,
      sections: [
        { heading: "Milestones", empty: "No club task matches yet.", items: groups.slice(0, 40).map(g => ({
          title: `Decisions of ${formatDate(g.decided_on)} · ${g.status}`,
          detail: clip(`${g.done} of ${plural(g.tasks.length, "task")} done${g.overdue ? ` · ${g.overdue} overdue` : ""}${g.risk ? ` · ${g.risk} due soon` : ""}${g.next ? ` · next: ${g.next.decision} (${g.next.owner}, due ${formatDate(g.next.due_on)})` : ""}`, 590),
          href, tone: toneOf[g.status] })) },
        { heading: "Overdue tasks", empty: "Nothing is overdue.", items: overdue.slice(0, 40).map(t => ({
          title: clip(t.decision, 200), detail: `${t.owner} · was due ${formatDate(t.due_on)} (${plural(daysBetween(t.due_on, today), "day")} late)`, href, tone: "attention" as const })) },
        { heading: `Due in the next ${plural(input.within, "day")}`, empty: "Nothing else is due soon.", items: soon.slice(0, 40).map(t => ({
          title: clip(t.decision, 200), detail: `${t.owner} · due ${formatDate(t.due_on)}`, href, tone: "attention" as const })) },
        { heading: "Open tasks by owner", empty: "No open task.", items: [...owners.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, 40)
          .map(([name, list]) => ({ title: name, detail: `${plural(list.length, "open task")}, next due ${formatDate(list.map(t => t.due_on).sort()[0])}`, tone: "info" as const })) },
      ],
      sources: ["Club tasks from meeting decisions"],
      assumptions: [
        "A milestone is the set of tasks decided at one meeting.",
        "The club task list keeps finished tasks for 30 days, so older finished tasks are not shown.",
        ...(input.keyword ? [`Only tasks mentioning "${input.keyword}".`] : []),
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGCM-013: an evidence summary of what the club did, for staff to verify.

type Extras = Awaited<ReturnType<typeof eventExtras>>;
const readFeedback: AgentTool<Extras> = {
  name: "read_event_feedback", domainService: "eventExtras", permission: "Events already read from the club page; the anonymous summary needs an officer grant",
  run: ({ scope }, args) => {
    const { club, events, officer } = z.object({ club: z.uuid(), events: z.array(z.uuid()).max(50), officer: z.boolean() }).parse(args);
    return eventExtras(scope, club, events, officer);
  },
  count: result => result.size,
};

export const clubEvidence = defineAgent({
  id: "aura.community.club-evidence", registryId: "AGCM-013", area: "community", version: 1,
  label: "Club achievement evidence",
  description: "Collect the events your club held, registrations, verified attendance, feedback and finished tasks into a summary for staff to verify.",
  roles: ["student", "faculty"], generation: "deterministic",
  input: z.object({ club: z.uuid(), from: localDate, to: localDate }).strict()
    .refine(value => value.to >= value.from && daysBetween(value.from, value.to) <= 366, { message: "Choose an end date on or after the start, within a year." }),
  fields: [clubField,
    { name: "from", label: "From", type: "date", required: true },
    { name: "to", label: "To", type: "date", required: true }],
  tools: [readClub, readClubTasks, readFeedback], maxToolCalls: 3,
  authorize: (scope, input) => requireOfficer(scope, input.club),
  async prepare({ call, query }, input) {
    const [page, tasks] = await Promise.all([call(readClub, input.club), call(readClubTasks, input.club)]);
    if (!page?.officer) throw unavailable();
    const inPeriod = page.events.filter(e => { const day = localDay(new Date(e.starts_at)); return day >= input.from && day <= input.to; });
    const held = inPeriod.filter(e => e.state === "completed");
    const cancelled = inPeriod.filter(e => e.state === "cancelled").length;
    const feedback: Extras = held.length ? await call(readFeedback, { club: input.club, events: held.map(e => e.id), officer: true }) : new Map();
    const done = tasks.filter(t => t.done);
    const members = page.people.filter(p => p.state === "active").length;
    const registered = held.reduce((sum, e) => sum + (e.total ?? 0), 0), attended = held.reduce((sum, e) => sum + (e.attended ?? 0), 0);
    const href = `/clubverse/${input.club}?${query}`;
    const rating = (id: string) => { const f = feedback.get(id); return f?.responses && f.average !== null ? f : null; };
    const lines = [
      `Evidence summary for ${page.club.name}, ${formatDate(input.from)} to ${formatDate(input.to)}`,
      "Status: prepared by a club officer. NOT VERIFIED. A staff member checks each item against the college records before it is used.",
      "",
      `Active members: ${members}`,
      `Events held: ${held.length} (${registered} registrations, ${attended} attendance records verified by club officers)`,
      ...held.slice(0, 30).map(e => { const f = rating(e.id); return `• ${formatDate(e.starts_at)} ${e.title}: ${e.total ?? 0} registered, ${e.attended ?? 0} attended${f ? `, feedback ${f.average} of 5 (${plural(f.responses, "response")})` : ""}`; }),
      ...(cancelled ? [`Events cancelled in the period: ${cancelled}`] : []),
      `Tasks finished in the last 30 days: ${done.length}`,
      ...done.slice(0, 20).map(t => `• ${t.decision} (${t.owner})`),
      "",
      "For the verifying staff member: event, registration and attendance figures come from the club's event records; task figures from the club task list.",
    ];
    return {
      summary: `${page.club.name}: ${plural(held.length, "event")} held with ${plural(registered, "registration")} and ${plural(attended, "verified attendance")}, ${plural(done.length, "task")} finished. Not verified: for staff review.`,
      sections: [
        { heading: "Events held in the period", empty: "No completed event in this period.", items: held.slice(0, 40).map(e => {
          const f = rating(e.id);
          return { title: clip(e.title, 200), href: `${href}#event-${e.id}`, tone: "info" as const,
            detail: `${formatDate(e.starts_at)} · ${e.location} · ${e.total ?? 0} registered, ${e.attended ?? 0} attendance verified by an officer${f ? ` · feedback ${f.average} of 5 from ${plural(f.responses, "response")}` : ""}` };
        }) },
        { heading: "Tasks finished in the last 30 days", empty: "No task was finished in the last 30 days.", items: done.slice(0, 40).map(t => ({
          title: clip(t.decision, 200), detail: `${t.owner} · was due ${formatDate(t.due_on)}`, href, tone: "ok" as const })) },
        { heading: "Verification", items: [{ title: "Waiting for staff verification",
          detail: "This summary changes no record. A staff member checks it against the records; officers cannot verify their own club's evidence.", tone: "attention" }] },
      ],
      draft: { title: clip(`Evidence summary: ${page.club.name}`, 200), body: clip(lines.join("\n"), 6000) },
      sources: ["Club events and registrations", "Officer-verified attendance", "Anonymous event feedback", "Club tasks", "Club members"],
      assumptions: [
        "Only events marked completed count as held; dates use the event start in college time.",
        "The club task list keeps finished tasks for 30 days, so older finished tasks are not counted.",
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGCM-014: a handover document for the incoming lead.

const readNotices: AgentTool<Awaited<ReturnType<typeof clubNotices>>> = {
  name: "read_club_notices", domainService: "clubNotices", permission: "Members and eligible readers of an active club",
  run: ({ scope }, club) => clubNotices(scope, z.uuid().parse(club)),
};

export const leadershipHandover = defineAgent({
  id: "aura.community.leadership-handover", registryId: "AGCM-014", area: "community", version: 1,
  label: "Leadership handover notes",
  description: "Prepare handover notes for the incoming club lead: who holds which role, open tasks, upcoming events, current notices and the club rules.",
  roles: ["student", "faculty"], generation: "deterministic",
  input: z.object({ club: z.uuid(), incoming: optionalText(100), notes: optionalText(1000) }).strict(),
  fields: [{ ...clubField, hint: "A club where you are the current lead.", options: async scope => {
    const led: FieldOption[] = [];
    for (const club of await officerClubs(scope)) if ((await clubView(scope, club.id))?.lead) led.push({ value: club.id, label: club.name });
    return led;
  } },
    { name: "incoming", label: "Incoming lead's name", type: "text", max: 100, hint: "Optional, used in the heading." },
    { name: "notes", label: "Anything else to pass on", type: "textarea", max: 1000 }],
  tools: [readClub, readClubTasks, readNotices], maxToolCalls: 3,
  async authorize(scope, input) {
    if (!(await clubView(scope, input.club))?.lead) throw new WorkflowError("Only the club's current lead can prepare handover notes.");
  },
  async prepare({ call, query, now }, input) {
    const [page, tasks, notices] = await Promise.all([call(readClub, input.club), call(readClubTasks, input.club), call(readNotices, input.club)]);
    if (!page?.lead) throw unavailable();
    const open = tasks.filter(t => !t.done);
    const upcoming = page.events.filter(e => new Date(e.ends_at) > now && !["completed", "cancelled"].includes(e.state));
    const pending = page.handovers.filter(h => !h.approved_at && !h.cancelled_at);
    const active = page.people.filter(p => p.state === "active").length, requested = page.people.filter(p => p.state === "requested").length;
    const href = `/clubverse/${input.club}?${query}`;
    const roleName = (kind: string) => (kind === "advisor" ? "faculty advisor" : kind);
    const joining: Record<string, string> = { open: "anyone eligible can join", approval: "officers approve each request", invitation: "by invitation only" };
    const audience: Record<string, string> = { students: "students", faculty: "faculty", campus: "students and faculty" };
    const body = [
      `Handover notes for ${page.club.name}${input.incoming ? `, for ${input.incoming}` : ""}`,
      `Prepared ${formatDate(now)} by the outgoing lead.`,
      "", "Purpose", page.club.purpose,
      "", "Rules", page.club.rules,
      "", `Membership: ${active} active, ${requested} waiting for a decision; ${joining[page.club.joining] ?? "see the club page"}; open to ${audience[page.club.audience] ?? "eligible members"}.`,
      "", "Roles held now",
      ...(page.grants.length ? page.grants.map(g => `• ${g.name}: ${roleName(g.kind)}`) : ["• No officer or advisor besides the lead."]),
      "", `Open tasks (${open.length})`,
      ...(open.length ? open.slice(0, 25).map(t => `• ${t.decision}: ${t.owner}, due ${formatDate(t.due_on)}${t.overdue ? " (overdue)" : ""}`) : ["• None."]),
      "", `Upcoming events (${upcoming.length})`,
      ...(upcoming.length ? upcoming.slice(0, 20).map(e => `• ${e.title}: ${formatDateTime(e.starts_at)}, ${e.location}, ${eventState[e.state] ?? words(e.state)}`) : ["• None."]),
      "", `Current notices (${notices.length})`,
      ...(notices.length ? notices.slice(0, 20).map(n => `• ${n.title}: shown until ${formatDate(n.expires_on)} to ${n.audience === "members" ? "members" : "everyone eligible"}`) : ["• None."]),
      "", "How the handover happens",
      "1. The outgoing lead submits the handover request for the incoming member on the club page.",
      "2. The college office reviews and approves it; only then does the lead role move.",
      "3. Officer and advisor roles stay as they are until the new lead changes them.",
      ...(input.notes ? ["", "Notes from the outgoing lead", input.notes] : []),
    ].join("\n");
    return {
      summary: `Handover notes for ${page.club.name}: ${plural(page.grants.length, "other role")}, ${plural(open.length, "open task")}, ${plural(upcoming.length, "upcoming event")} and ${plural(notices.length, "current notice")}.`,
      sections: [
        { heading: "Roles held now", empty: "No officer or advisor besides you.", items: page.grants.slice(0, 40).map(g => ({ title: g.name, detail: roleName(g.kind), tone: "info" as const })) },
        { heading: "Open tasks", empty: "No open task.", items: open.slice(0, 40).map(t => ({ title: clip(t.decision, 200),
          detail: `${t.owner} · due ${formatDate(t.due_on)}${t.overdue ? " · overdue" : ""}`, href, tone: t.overdue ? "attention" as const : "info" as const })) },
        { heading: "Upcoming events", empty: "No upcoming event.", items: upcoming.slice(0, 40).map(e => ({ title: clip(e.title, 200),
          detail: `${formatDateTime(e.starts_at)} · ${eventState[e.state] ?? words(e.state)}`, href: `${href}#event-${e.id}`, tone: "info" as const })) },
        { heading: "Current notices", empty: "No current notice.", items: notices.slice(0, 40).map(n => ({ title: clip(n.title, 200),
          detail: `Shown until ${formatDate(n.expires_on)} to ${n.audience === "members" ? "members" : "everyone eligible"}`, href, tone: "info" as const })) },
        { heading: "Handover requests", empty: "No handover request is waiting. Submit one on the club page when the notes are agreed.",
          items: pending.slice(0, 40).map(h => ({ title: `Waiting for office approval: ${h.name}`, detail: clip(h.notes, 590), href, tone: "attention" as const })) },
      ],
      draft: { title: clip(`Handover notes: ${page.club.name}`, 200), body: clip(body, 6000) },
      sources: ["Club profile and rules", "Club roles", "Club members", "Club tasks", "Club events", "Club notices", "Handover requests"],
      assumptions: ["These notes change nothing. The lead role moves only through the handover request the college office approves."],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGCM-015: a shared event with an overlapping club, saved as a private draft in the caller's club after confirmation.

type Peer = { id: string; name: string; purpose: string; category_id: string; category: string; club_state: string };
const readClubs: AgentTool<Awaited<ReturnType<typeof clubs>>> = {
  name: "read_recognised_clubs", domainService: "clubs", permission: "Active clubs open to the caller's role",
  run: ({ scope }, category) => clubs(scope, "", z.string().max(40).parse(category ?? "")), count: result => result.recognized.length,
};
const readDepartments: AgentTool<Map<string, string | null>> = {
  name: "read_club_departments", domainService: "clubDepartment", permission: "Department links of clubs already read from the club directory",
  run: async ({ scope }, ids) => new Map(await Promise.all(z.array(z.uuid()).max(100).parse(ids)
    .map(async id => [id, (await clubDepartment(scope, id))?.name ?? null] as const))),
  count: result => result.size,
};
const readUpcoming: AgentTool<Awaited<ReturnType<typeof upcomingEvents>>> = {
  name: "read_upcoming_events", domainService: "upcomingEvents", permission: "Published events the caller may see",
  run: ({ scope }) => upcomingEvents(scope, 50),
};
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The college-local day of an upcoming event, from the reader's "05 Dec 2026, 04:30 PM" text. */
const eventDay = (value: string) => {
  const match = value.match(/^(\d{2}) (\w{3}) (\d{4})/);
  const month = match ? months.indexOf(match[2]) : -1;
  return match && month >= 0 ? `${match[3]}-${String(month + 1).padStart(2, "0")}-${match[1]}` : null;
};
const ignored = new Set(["the", "and", "for", "with", "club", "clubs", "students", "student", "from", "into", "that", "this", "their", "about", "through", "weekly", "monthly"]);
const keywords = (value: string) => new Set(value.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 3 && !ignored.has(word)));

export const crossClubCollaboration = defineAgent({
  id: "aura.community.cross-club-collaboration", registryId: "AGCM-015", area: "community", version: 1,
  label: "Shared event with another club",
  description: "Find recognised clubs that overlap with yours and prepare a shared event proposal, saved as a private draft in your club only after you confirm.",
  roles: ["student", "faculty"], generation: "deterministic",
  input: z.object({
    club: z.uuid(), partner: z.uuid().optional(), title: text(140), location: text(180),
    starts: localDateTime, ends: localDateTime, capacity: count(1, 10000), window: count(1, 30).default(7),
  }).strict().refine(value => value.ends > value.starts, { message: "The event must end after it starts." }),
  fields: [clubField,
    { name: "partner", label: "Partner club", type: "select", hint: "Optional. Leave empty to use the closest match.", options: async scope =>
      ["student", "faculty"].includes(scope.role) ? (await clubs(scope, "", "")).recognized.filter(c => c.club_state === "active").map(c => ({ value: c.id, label: c.name })) : [] },
    { name: "title", label: "Shared event title", type: "text", required: true, max: 140 },
    { name: "location", label: "Location", type: "text", required: true, max: 180 },
    { name: "starts", label: "Starts", type: "datetime", required: true, example: "2027-03-10T10:00" },
    { name: "ends", label: "Ends", type: "datetime", required: true, example: "2027-03-10T12:00" },
    { name: "capacity", label: "Capacity", type: "number", required: true, min: 1, max: 10000 },
    { name: "window", label: "Look for published events within (days)", type: "number", min: 1, max: 30 }],
  tools: [readClub, readClubs, readDepartments, readUpcoming], maxToolCalls: 6,
  authorize: (scope, input) => requireOfficer(scope, input.club),
  async prepare({ call, now }, input) {
    const day = input.starts.slice(0, 10);
    if (atLocal(day, input.starts.slice(11)) <= now) throw new WorkflowError("Choose a future start for the shared event.");
    const page = await call(readClub, input.club);
    if (!page?.officer || page.club.club_state !== "active") throw unavailable();
    const own: Peer = page.club;
    // Clubs of the same category first (each directory read is capped), then the wider directory.
    const [sameCategory, directory, events] = await Promise.all([call(readClubs, own.category_id), call(readClubs, ""), call(readUpcoming)]);
    const peers = new Map<string, Peer>();
    for (const c of [...sameCategory.recognized, ...directory.recognized]) if (c.id !== own.id && c.club_state === "active") peers.set(c.id, c);
    if (input.partner && input.partner !== own.id && !peers.has(input.partner)) {
      const chosen = await call(readClub, input.partner);
      if (chosen?.club.club_state === "active") peers.set(chosen.club.id, chosen.club);
    }
    if (input.partner && !peers.has(input.partner)) throw new WorkflowError("Choose a recognised club you can see as the partner.");
    const others = [...peers.values()];
    const candidates = [...others.filter(c => c.id === input.partner), ...others.filter(c => c.id !== input.partner)].slice(0, 99);
    const departments = await call(readDepartments, [own.id, ...candidates.map(c => c.id)]);
    const ownDepartment = departments.get(own.id) ?? null, ownWords = keywords(own.purpose);
    const nearby = events.filter(e => { const d = eventDay(e.starts); return d !== null && Math.abs(daysBetween(day, d)) <= input.window; });
    const scored = candidates.map(club => {
      const reasons: string[] = [];
      let score = 0;
      if (club.category_id === own.category_id) { score += 2; reasons.push(`same category (${club.category})`); }
      const department = departments.get(club.id) ?? null;
      if (department && department === ownDepartment) { score += 2; reasons.push(`both linked to ${department}`); }
      const shared = [...keywords(club.purpose)].filter(word => ownWords.has(word)).slice(0, 3);
      if (shared.length) { score += Math.min(2, shared.length); reasons.push(`shared interests: ${shared.join(", ")}`); }
      const theirs = nearby.filter(e => e.club_id === club.id).length;
      if (theirs) { score += 1; reasons.push(`${plural(theirs, "published event")} of theirs within ${plural(input.window, "day")}`); }
      return { club, score, reasons };
    }).filter(row => row.score > 0 || row.club.id === input.partner).sort((a, b) => b.score - a.score || a.club.name.localeCompare(b.club.name));
    const chosen = scored.find(row => row.club.id === input.partner) ?? scored[0];
    if (!chosen) throw new WorkflowError("No recognised club overlaps with yours yet. Choose a partner club.");
    const partner: Peer = chosen.club;
    const when = `${formatDateTime(atLocal(day, input.starts.slice(11)))} to ${formatDateTime(atLocal(input.ends.slice(0, 10), input.ends.slice(11)))}`;
    const sameDay = nearby.filter(e => eventDay(e.starts) === day);
    const body = [
      `Proposed shared event: ${own.name} with ${partner.name}`,
      "Status: draft proposal. Not yet agreed with the partner club, not sent for approval and not published.",
      "",
      `Why these clubs: ${chosen.reasons.length ? chosen.reasons.join("; ") : "chosen by the organiser"}.`,
      `When: ${when}`,
      `Where: ${input.location}`,
      `Capacity: ${input.capacity}, open to everyone eligible for either club.`,
      "",
      "Shared work to agree between the officers of both clubs:",
      "• Programme and speakers",
      "• Volunteers from each club",
      "• Venue booking and equipment",
      "• Publicity to both clubs' members",
      "",
      sameDay.length ? `Published events on the same day to check: ${sameDay.slice(0, 5).map(e => `${e.title} (${e.club})`).join("; ")}.` : "No other published event is on the same day.",
      "",
      `Next steps: share this draft with ${partner.name}'s officers, agree who does what, then send it for approval through the usual event steps.`,
    ].join("\n");
    return {
      summary: clip(`Proposed shared event with ${partner.name} on ${formatDate(day)}${chosen.reasons.length ? ` (${chosen.reasons.join("; ")})` : ""}. Confirming saves a private draft in ${own.name} only.`, 400),
      sections: [
        { heading: "Clubs that overlap with yours", items: scored.slice(0, 10).map(row => ({ title: `${row.club.name}${row.club.id === partner.id ? " · proposed partner" : ""}`,
          detail: clip(row.reasons.join("; ") || "chosen by you", 590), tone: row.club.id === partner.id ? "ok" as const : "info" as const })) },
        { heading: `Published events within ${plural(input.window, "day")}`, empty: "No published event is near that date.",
          items: nearby.slice(0, 40).map(e => ({ title: clip(e.title, 200), detail: `${e.club} · ${e.starts} · ${e.location}`, tone: eventDay(e.starts) === day ? "attention" as const : "info" as const })) },
      ],
      draft: { title: input.title, body: clip(body, 4000) },
      sources: ["Your club's page", "Recognised clubs", "Club department links", "Published club events"],
      assumptions: [
        "Overlap counts the same category, the same linked department, shared words in the clubs' purposes, and nearby published events.",
        "Up to 50 clubs of the same category and 50 from the wider directory are compared.",
        "The partner club is not contacted. The draft is visible only to your club's officers until it goes through approval.",
      ],
    };
  },
  write: {
    action: "save_shared_event_draft", label: "Save as private event draft", resultHref: (ref, input) => `/clubverse/${String(input.club)}#event-${ref}`,
    effect: "Saves one private event draft in your club with this proposal; agreeing with the partner club, approval and publishing stay with people.",
    domainService: "changeClub (event draft)",
    async run(scope, input, preview) {
      const ref = await changeClub(scope, { operation: "event-draft", club: input.club, title: input.title, location: input.location,
        requirements: (preview.draft?.body ?? "").slice(0, 4000), audience: "eligible", starts: input.starts, ends: input.ends, capacity: input.capacity });
      return { kind: "club_event_draft", ref };
    },
  },
});

export const communityProgramsAgents: CatalogAgent[] = [
  competitionChecklist, tournamentPlanner, trainingPlanner, clubMilestones, clubEvidence, leadershipHandover, crossClubCollaboration,
];
