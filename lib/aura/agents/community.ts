import { z } from "zod";
import { WorkflowError } from "../../assignments";
import { addClubTask, clubTasks, type ClubTask } from "../../club-tasks";
import { catalogOptions, clubs, clubView, officerClub, officerClubs } from "../../club-views";
import { changeClub, eligible, eventSchedule } from "../../clubverse";
import { transaction } from "../../db";
import { mentorDiscovery } from "../../mentor-discovery";
import { clubEventMessage, oneLine } from "../../prepared-message";
import { researchTeams } from "../../research-teams";
import type { Scope } from "../../scope";
import { discoverableProfiles } from "../../student-life";
import {
  count, defineAgent, formatDate, formatDateTime, localDate, localDateTime, optionalText, plural, text,
  type AgentField, type AgentPreview, type AgentTool, type CatalogAgent, type FieldOption, type PreviewItem,
} from "./types";
import { viewerLocale } from "../../locale-format";

// AURA catalog · community (AGCM-001…008). Club agents run for students and faculty who hold an active lead or officer
// grant on the chosen club (checked again on confirmation); team formation runs for any student or faculty member and
// only ever suggests people who chose to share their interests. Every read goes through the CLUBVERSE, mentoring,
// research-team and profile readers; writes are one existing service call that saves a draft or a task.

type ClubPage = NonNullable<Awaited<ReturnType<typeof clubView>>>;
type ClubEvent = ClubPage["events"][number];
type Call = <T>(tool: AgentTool<T>, args?: unknown) => Promise<T>;

const roles = ["student", "faculty"] as const;
const clubId = z.uuid("Choose a club from the list.");
const eventId = z.uuid("Choose an event from the list.");
const audienceLabel = { students: "Students", faculty: "Faculty", campus: "Students and faculty" } as const;
const joiningLabel = { open: "Anyone eligible can join directly", approval: "Officers approve each joining request", invitation: "Members join by invitation from an officer" } as const;
const eventStateLabel: Record<string, string> = {
  draft: "draft", pending_approval: "waiting for approval", approved: "approved", published: "published",
  registration_open: "registration open", registration_closed: "registration closed", in_progress: "in progress",
  completed: "completed", cancelled: "cancelled",
};
const stateText = (state: string) => eventStateLabel[state] ?? state.replace(/_/g, " ");
const timeOnly = (value: Date, timezone: string) => new Intl.DateTimeFormat(viewerLocale(), { timeStyle: "short", timeZone: timezone }).format(value);
const today = (timezone: string) => new Date().toLocaleDateString("sv-SE", { timeZone: timezone });
const dayText = (day: string) => formatDate(`${day}T12:00:00Z`, "UTC");
export const rupees = (paise: number) => new Intl.NumberFormat(viewerLocale(), { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(paise / 100);
const clubHref = (club: string, query: string) => `/clubverse/${club}?${query}`;

// ---- Tools: each wraps one existing access-checked reader -------------------------------------------------------

const readCategories: AgentTool<Awaited<ReturnType<typeof catalogOptions>>> = {
  name: "read_club_categories", domainService: "catalogOptions", permission: "Public catalog of club categories and templates",
  run: () => catalogOptions(), count: result => result.categories.length,
};
const readClubs: AgentTool<Awaited<ReturnType<typeof clubs>>> = {
  name: "read_clubs", domainService: "clubs", permission: "Active membership; clubs visible to the caller's audience and own proposals",
  run: ({ scope }, args) => { const { search, category } = args as { search: string; category: string }; return clubs(scope, search, category); },
  count: result => result.recognized.length + result.proposals.length,
};
const readClub: AgentTool<Awaited<ReturnType<typeof clubView>>> = {
  name: "read_club", domainService: "clubView", permission: "Active membership; member list and all events for club officers",
  run: ({ scope }, args) => clubView(scope, args as string), count: view => (view ? view.people.length + view.events.length : 0),
};
const readTasks: AgentTool<ClubTask[]> = {
  name: "read_club_tasks", domainService: "clubTasks", permission: "Active club member",
  run: ({ scope }, args) => clubTasks(scope, args as string),
};
const checkSchedule: AgentTool<{ starts: Date; ends: Date }> = {
  name: "check_event_schedule", domainService: "eventSchedule", permission: "College time zone; future start and an end after it",
  run: ({ scope }, args) => {
    const { starts, ends } = args as { starts: string; ends: string };
    return transaction(client => eventSchedule(client, scope.institution, { starts, ends } as unknown as Parameters<typeof eventSchedule>[2]));
  },
  count: () => 1,
};
const readProfiles: AgentTool<Awaited<ReturnType<typeof discoverableProfiles>>> = {
  name: "read_shared_profiles", domainService: "discoverableProfiles", permission: "Profile visibility chosen by each student, with discovery left on",
  run: ({ scope }) => discoverableProfiles(scope),
};
const readMentors: AgentTool<Awaited<ReturnType<typeof mentorDiscovery>>> = {
  name: "read_mentor_listings", domainService: "mentorDiscovery", permission: "Published mentor listings, for students",
  run: ({ scope }) => mentorDiscovery(scope), count: result => result.listings.length,
};
const readResearch: AgentTool<Awaited<ReturnType<typeof researchTeams>>> = {
  name: "read_research_teams", domainService: "researchTeams", permission: "Open research teams in the caller's department, or teams they lead",
  run: ({ scope }) => researchTeams(scope),
};

// ---- Shared club helpers -------------------------------------------------------------------------------------------

const clubOptions = async (scope: Scope): Promise<FieldOption[]> =>
  (await officerClubs(scope)).map(club => ({ value: club.id, label: club.name }));

const upcoming = (events: ClubEvent[]) =>
  events.filter(event => new Date(event.ends_at).getTime() > Date.now() && !["cancelled", "completed"].includes(event.state));

/** Upcoming events of the clubs the caller runs, for choosing an event (club · title · date). */
async function eventOptions(scope: Scope): Promise<FieldOption[]> {
  const options: FieldOption[] = [];
  for (const club of (await officerClubs(scope)).slice(0, 10)) {
    const view = await clubView(scope, club.id);
    for (const event of view?.officer ? upcoming(view.events) : []) {
      options.push({ value: event.id, label: `${club.name} · ${event.title} · ${formatDate(event.starts_at, club.timezone)}` });
    }
  }
  return options.slice(0, 60);
}

const clubField: AgentField = { name: "club", label: "Club", type: "select", required: true, options: clubOptions, hint: "Clubs where you are a lead or officer." };
/** Clubs the caller runs with an upcoming event listed first, in the same order as the event choices, so the first club and first event match. */
async function eventClubOptions(scope: Scope): Promise<FieldOption[]> {
  const clubs = await officerClubs(scope);
  const busy = new Set<string>();
  for (const club of clubs.slice(0, 10)) {
    const view = await clubView(scope, club.id);
    if (view?.officer && upcoming(view.events).length) busy.add(club.id);
  }
  return [...clubs.filter(club => busy.has(club.id)), ...clubs.filter(club => !busy.has(club.id))].map(club => ({ value: club.id, label: club.name }));
}
const eventClubField: AgentField = { ...clubField, options: eventClubOptions };
const eventField = (required = true): AgentField => ({ name: "event", label: "Event", type: "select", required, options: eventOptions, hint: "An upcoming event of the chosen club." });

async function officerOnly(scope: Scope, input: { club: string }) {
  if (!(await officerClub(scope, input.club))) throw new WorkflowError("Choose a club where you currently hold a lead or officer role.");
}

async function officerView(call: Call, club: string) {
  const view = await call(readClub, club);
  if (!view?.officer || view.club.club_state !== "active") throw new WorkflowError("Choose a club where you currently hold a lead or officer role.");
  return view;
}

function chosenEvent(view: ClubPage, id: string) {
  const event = upcoming(view.events).find(row => row.id === id);
  if (!event) throw new WorkflowError("Choose an upcoming event of this club.");
  return event;
}

const activeMembers = (view: ClubPage) => view.people.filter(person => person.state === "active");

// ---- AGCM-001 Club creation ---------------------------------------------------------------------------------------

const stopWords = new Set(["club", "clubs", "society", "the", "and", "for", "of", "circle", "team", "group", "cell", "association", "forum",
  "community", "college", "campus", "students", "student", "faculty", "with", "about", "their", "will", "members", "member", "where", "which", "through"]);
const words = (value: string, min: number) =>
  new Set(value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= min && !stopWords.has(word)));

const proposalInput = z.object({
  name: text(120), purpose: text(4000), category: text(40), template: optionalText(40),
  audience: z.enum(["students", "faculty", "campus"]), joining: z.enum(["open", "approval", "invitation"]), rules: optionalText(4000),
}).strict();
type ProposalInput = z.infer<typeof proposalInput>;

/** The organizer's rules, or a starter set built from the audience and joining policy they chose. */
function proposalRules(input: ProposalInput) {
  return input.rules ?? [
    `1. Membership: ${audienceLabel[input.audience]} of the college. ${joiningLabel[input.joining]}.`,
    "2. The lead and officers organize activities and keep the member list current.",
    "3. Officers draft events, which need college approval before they are published.",
    "4. Members follow the college code of conduct at every club activity.",
    "5. A change of lead goes through a recorded handover approved by the college.",
  ].join("\n");
}

export const clubProposal = defineAgent<ProposalInput>({
  id: "aura.community.club-proposal", registryId: "AGCM-001", area: "community", version: 1,
  label: "Prepare a club proposal",
  description: "Check a new club idea against existing clubs and the proposal rules, then save it as your private proposal draft.",
  roles, generation: "deterministic", input: proposalInput,
  fields: [
    { name: "name", label: "Club name", type: "text", required: true, max: 120 },
    { name: "purpose", label: "Purpose", type: "textarea", required: true, max: 4000, hint: "What members will do together and how often." },
    { name: "category", label: "Category", type: "select", required: true,
      options: async () => (await catalogOptions()).categories.map(item => ({ value: item.id, label: item.label })) },
    { name: "template", label: "Template", type: "select",
      options: async () => (await catalogOptions()).templates.map(item => ({ value: item.id, label: item.label })), hint: "Optional. It must belong to the category." },
    { name: "audience", label: "Who can join", type: "select", required: true,
      // Only audiences that include the organizer, who must be able to lead the club.
      options: async scope => ([{ value: "students", label: "Students" }, { value: "faculty", label: "Faculty" }, { value: "campus", label: "Students and faculty" }] as const)
        .filter(option => eligible(option.value, scope.role)).map(option => ({ ...option })) },
    { name: "joining", label: "Joining policy", type: "select", required: true,
      options: [{ value: "open", label: "Open joining" }, { value: "approval", label: "Officer approval" }, { value: "invitation", label: "Invitation only" }] },
    { name: "rules", label: "Club rules", type: "textarea", max: 4000, hint: "Optional. Leave empty to start from a standard set you can edit later." },
  ],
  tools: [readCategories, readClubs], maxToolCalls: 3,
  async prepare({ scope, call, query }, input) {
    if (!eligible(input.audience, scope.role)) throw new WorkflowError("Choose an audience that includes you, so you can lead the club.");
    const catalog = await call(readCategories);
    const category = catalog.categories.find(item => item.id === input.category);
    if (!category) throw new WorkflowError("Choose a category from the list.");
    const template = input.template ? catalog.templates.find(item => item.id === input.template) : undefined;
    if (input.template && template?.category_id !== input.category) throw new WorkflowError("Choose a template from the selected category.");
    const nameWords = words(input.name, 3);
    const search = [...nameWords].sort((a, b) => b.length - a.length || a.localeCompare(b))[0] ?? "";
    const [sameCategory, sameName] = await Promise.all([
      call(readClubs, { search: "", category: input.category }),
      search ? call(readClubs, { search, category: "" }) : Promise.resolve({ recognized: [], proposals: [] }),
    ]);
    const purposeWords = words(input.purpose, 5);
    const seen = new Map<string, { id: string; name: string; category: string; score: number; shared: string[] }>();
    for (const club of [...sameCategory.recognized, ...sameName.recognized]) {
      if (seen.has(club.id)) continue;
      const nameShared = [...words(club.name, 3)].filter(word => nameWords.has(word));
      const purposeShared = [...words(`${club.name} ${club.purpose}`, 5)].filter(word => purposeWords.has(word) && !nameShared.includes(word));
      if (!nameShared.length && purposeShared.length < 3) continue;
      seen.set(club.id, { id: club.id, name: club.name, category: club.category,
        score: nameShared.length * 3 + purposeShared.length, shared: [...nameShared, ...purposeShared].slice(0, 5) });
    }
    const similar = [...seen.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, 8);
    const own = [...sameCategory.proposals, ...sameName.proposals].find(item => item.name.trim().toLowerCase() === input.name.trim().toLowerCase());
    const rules = proposalRules(input);
    const checks: PreviewItem[] = [
      { title: "Name", detail: `${input.name.length} of 120 characters`, tone: "ok" },
      input.purpose.length < 80
        ? { title: "Purpose", detail: "Short. Reviewers look for what members will do and how often.", tone: "attention" }
        : { title: "Purpose", detail: `${input.purpose.length} characters`, tone: "ok" },
      { title: "Rules", detail: input.rules ? "Your own rules are included." : "A standard set was prepared from your audience and joining policy. Edit it before you submit.",
        tone: input.rules ? "ok" : "info" },
      { title: "Category and template", detail: template ? `${category.label} · ${template.label}` : `${category.label} · no template`, tone: "ok" },
      { title: "Audience", detail: `${audienceLabel[input.audience]} · ${joiningLabel[input.joining]}`, tone: "ok" },
    ];
    if (own) checks.push({ title: "You already have a proposal with this name", detail: "Consider revising that draft instead of starting another.", href: `/clubverse?${query}#community-proposals`, tone: "attention" });
    return {
      summary: similar.length
        ? `${plural(similar.length, "existing club")} look similar to "${oneLine(input.name)}". Check them before saving your proposal draft.`
        : `No similar recognized club found for "${oneLine(input.name)}". The proposal draft is ready to save.`,
      sections: [
        { heading: "Similar recognized clubs", empty: "No recognized club shares its name or several purpose words.",
          items: similar.map(club => ({ title: club.name, detail: `${club.category} · shares: ${club.shared.join(", ")}`, href: clubHref(club.id, query), tone: "attention" as const })) },
        { heading: "Proposal checks", items: checks },
      ],
      draft: { title: oneLine(input.name), body: [`Purpose\n${input.purpose}`, `Rules\n${rules}`,
        `Category: ${category.label}${template ? ` · ${template.label}` : ""}`, `Audience: ${audienceLabel[input.audience]}`, `Joining: ${joiningLabel[input.joining]}`].join("\n\n").slice(0, 6000) },
      sources: ["Club categories and templates", "Recognized clubs you can see", "Your club proposals"],
      assumptions: ["Similarity compares shared words in names and purposes; it does not judge whether two clubs really overlap."],
    };
  },
  write: {
    action: "draft_club_proposal", label: "Save club proposal draft", domainService: "changeClub", resultHref: ref => `/clubverse/${ref}`,
    effect: "Saves one private club proposal draft in your name; submitting it and the college's recognition decision stay with people.",
    async run(scope, input) {
      const ref = await changeClub(scope, { operation: "draft", name: input.name, purpose: input.purpose, rules: proposalRules(input),
        category: input.category, ...(input.template ? { template: input.template } : {}), joining: input.joining, audience: input.audience });
      return { kind: "club_proposal", ref };
    },
  },
});

// ---- AGCM-002 Club administration ---------------------------------------------------------------------------------

const adminInput = z.object({ club: clubId, decision: text(500), due: localDate, owner: optionalText(100) }).strict();
type AdminInput = z.infer<typeof adminInput>;

/** The named active member, or the active member with the fewest open tasks (alphabetical on a tie). */
function taskOwner(view: ClubPage, tasks: ClubTask[], name?: string) {
  const members = activeMembers(view);
  if (name) {
    const matches = members.filter(person => person.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (matches.length !== 1) throw new WorkflowError(matches.length ? "Two active members share that name. Assign it from the club page." : "Name an active member of this club as the owner.");
    return matches[0];
  }
  const load = (id: string) => tasks.filter(task => !task.done && task.owner_id === id).length;
  const sorted = [...members].sort((a, b) => load(a.account_id) - load(b.account_id) || a.name.localeCompare(b.name) || a.account_id.localeCompare(b.account_id));
  if (!sorted.length) throw new WorkflowError("This club has no active members to assign.");
  return sorted[0];
}

export const clubAdministration = defineAgent<AdminInput>({
  id: "aura.community.club-administration", registryId: "AGCM-002", area: "community", version: 1,
  label: "Organize club members and tasks",
  description: "See who is active, who has open or overdue tasks and who has nothing assigned, then save one new task for the right member.",
  roles, generation: "deterministic", input: adminInput,
  fields: [clubField,
    { name: "decision", label: "New task", type: "textarea", required: true, max: 500, hint: "The decision or job to hand to a member." },
    { name: "due", label: "Due date", type: "date", required: true },
    { name: "owner", label: "Owner's name", type: "text", max: 100, hint: "Optional. Leave empty to give it to the active member with the fewest open tasks." }],
  tools: [readClub, readTasks], maxToolCalls: 2, authorize: officerOnly,
  async prepare({ call, query }, input) {
    const [view, tasks] = await Promise.all([officerView(call, input.club), call(readTasks, input.club)]);
    if (input.due < today(view.club.timezone)) throw new WorkflowError("Choose a due date from today onwards.");
    const members = activeMembers(view);
    const open = tasks.filter(task => !task.done);
    const overdue = open.filter(task => task.overdue);
    const loads = members.map(person => ({ person, open: open.filter(task => task.owner_id === person.account_id).length, overdue: overdue.filter(task => task.owner_id === person.account_id).length }));
    const idle = loads.filter(row => !row.open);
    const requested = view.people.filter(person => person.state === "requested");
    const invited = view.people.filter(person => person.state === "invited");
    const owner = taskOwner(view, tasks, input.owner);
    const href = clubHref(input.club, query);
    return {
      summary: `${view.club.name}: ${plural(members.length, "active member")}, ${plural(open.length, "open task")} (${overdue.length} overdue), ${plural(idle.length, "member")} with nothing assigned.`,
      sections: [
        { heading: "Membership", items: [
          { title: "Active members", detail: String(members.length), href, tone: "ok" },
          { title: "Joining requests waiting", detail: requested.length ? requested.map(person => person.name).slice(0, 10).join(", ").slice(0, 580) : "None", href, tone: requested.length ? "attention" : "ok" },
          { title: "Invitations not yet answered", detail: String(invited.length), href, tone: "info" },
          view.lead
            ? { title: "Officer and advisor roles", detail: view.grants.length ? view.grants.map(grant => `${grant.name} (${grant.kind})`).slice(0, 12).join(", ").slice(0, 580) : "No officers besides you", tone: "info" }
            : { title: "Officer and advisor roles", detail: "Only the club lead sees the full list of roles.", tone: "info" },
        ] },
        { heading: "Open tasks by member", empty: "No member has an open task.",
          items: loads.filter(row => row.open).sort((a, b) => b.open - a.open || a.person.name.localeCompare(b.person.name)).slice(0, 40)
            .map(row => ({ title: row.person.name, detail: `${plural(row.open, "open task")}${row.overdue ? `, ${row.overdue} overdue` : ""}`, href, tone: row.overdue ? "attention" as const : "info" as const })) },
        { heading: "Overdue tasks", empty: "Nothing is overdue.",
          items: overdue.slice(0, 40).map(task => ({ title: task.decision.slice(0, 200), detail: `${task.owner} · was due ${dayText(task.due_on)}`, href, tone: "attention" as const })) },
        { heading: "Members with nothing assigned", empty: "Every active member has at least one open task.",
          items: idle.slice(0, 40).map(row => ({ title: row.person.name, detail: "No open task", tone: "info" as const })) },
        { heading: "Task to save", items: [
          { title: "Task", detail: input.decision },
          { title: "Assigned to", detail: owner.name },
          { title: "Due", detail: dayText(input.due) },
        ] },
      ],
      sources: ["Club members", "Club officer roles", "Club tasks"],
      assumptions: [input.owner ? "The owner is the active member you named." : "The owner is the active member with the fewest open tasks; names break a tie."],
    };
  },
  write: {
    action: "save_club_task", label: "Save club task", domainService: "addClubTask", resultHref: (_ref, input) => `/clubverse/${input.club}`,
    effect: "Adds one task with this owner and due date to the club's task list; the owner decides when it is done.",
    async run(scope, input, preview) {
      const [view, tasks] = await Promise.all([clubView(scope, input.club), clubTasks(scope, input.club)]);
      if (!view?.officer) throw new WorkflowError("This CLUBVERSE action is unavailable.");
      const owner = taskOwner(view, tasks, input.owner);
      const shown = preview.sections.find(section => section.heading === "Task to save")?.items.find(item => item.title === "Assigned to")?.detail;
      if (shown !== owner.name) throw new WorkflowError("The club's tasks changed since this preview. Prepare it again.");
      const ref = await addClubTask(scope, { club: input.club, decided: today(view.club.timezone), decision: input.decision, owner: owner.account_id, due: input.due });
      return { kind: "club_task", ref };
    },
  },
});

// ---- AGCM-003 Event planning (model-assisted wording) --------------------------------------------------------------

const planInput = z.object({
  club: clubId, title: text(140), location: text(180), starts: localDateTime, ends: localDateTime,
  capacity: count(1, 10000), audience: z.enum(["club", "eligible"]), requirements: text(2500),
}).strict();
type PlanInput = z.infer<typeof planInput>;
const modelNeeded = "Wording needs an approved AI model, which is not set up for this college. The facts below are ready to use.";

export const eventPlanning = defineAgent<PlanInput>({
  id: "aura.community.event-planning", registryId: "AGCM-003", area: "community", version: 1,
  label: "Plan a club event",
  description: "Check an event idea against the club's rules, its other events, capacity and audience, then save it as a private event draft after you review it.",
  roles, generation: "needs_model", input: planInput,
  fields: [clubField,
    { name: "title", label: "Event title", type: "text", required: true, max: 140 },
    { name: "location", label: "Location", type: "text", required: true, max: 180 },
    { name: "starts", label: "Starts", type: "datetime", required: true, example: "2027-03-10T10:00" },
    { name: "ends", label: "Ends", type: "datetime", required: true, example: "2027-03-10T12:00" },
    { name: "capacity", label: "Capacity", type: "number", required: true, min: 1, max: 10000 },
    { name: "audience", label: "Who can register", type: "select", required: true, options: [{ value: "club", label: "Club members only" }, { value: "eligible", label: "All eligible students" }] },
    { name: "requirements", label: "What attendees need to know", type: "textarea", required: true, max: 2500 }],
  tools: [readClub, checkSchedule], maxToolCalls: 2, authorize: officerOnly,
  async prepare({ call, query, writer }, input) {
    const [view, schedule] = await Promise.all([officerView(call, input.club), call(checkSchedule, { starts: input.starts, ends: input.ends })]);
    const tz = view.club.timezone;
    const starts = new Date(schedule.starts), ends = new Date(schedule.ends);
    const hours = (ends.getTime() - starts.getTime()) / 36e5;
    const members = activeMembers(view).length;
    const clashes = view.events.filter(event => !["cancelled", "completed"].includes(event.state)
      && new Date(event.starts_at) < ends && new Date(event.ends_at) > starts);
    const when = `${formatDateTime(starts, tz)} to ${formatDateTime(ends, tz)}`;
    const checks: PreviewItem[] = [
      { title: "Schedule", detail: `${when} · ${hours < 1 ? `${Math.round(hours * 60)} minutes` : `${Math.round(hours * 10) / 10} hours`}`, tone: hours > 12 ? "attention" : "ok" },
      { title: "Capacity and audience", tone: input.audience === "club" && input.capacity > members ? "attention" : "ok",
        detail: input.audience === "club"
          ? `${input.capacity} seats for club members only; the club has ${plural(members, "active member")}.`
          : `${input.capacity} seats open to all eligible students.` },
      { title: "Club rules", detail: view.club.rules.slice(0, 580), tone: "info" },
    ];
    const facts = [`Event: ${oneLine(input.title)}`, `Club: ${oneLine(view.club.name)}`, `When: ${when}`, `Location: ${oneLine(input.location)}`,
      `Capacity: ${input.capacity}`, `Audience: ${input.audience === "club" ? "club members only" : "eligible students"}`, `Organizer notes: ${oneLine(input.requirements)}`];
    const wording = writer ? (await writer.write({ agent: "aura.community.event-planning", purpose: "Event description and agenda", facts, maxCharacters: 1400 },
      AbortSignal.timeout(15000))).trim().slice(0, 1400) : "";
    const preview: AgentPreview = {
      summary: clashes.length
        ? `${oneLine(input.title)} overlaps ${plural(clashes.length, "other club event")}. Review the draft before saving.`
        : `${oneLine(input.title)} fits the club's calendar. Review the draft before saving.`,
      sections: [
        { heading: "Checks", items: checks },
        { heading: "Other club events at the same time", empty: "No other club event overlaps this time.",
          items: clashes.slice(0, 20).map(event => ({ title: event.title, detail: `${formatDateTime(event.starts_at, tz)} · ${stateText(event.state)}`, href: `${clubHref(input.club, query)}#event-${event.id}`, tone: "attention" as const })) },
        { heading: "Before the event can run", items: [
          { title: "Request a venue", detail: `Ask for ${oneLine(input.location)} through resource bookings once the draft is saved; this plan books nothing.`, href: `/clubverse/booking?${query}`, tone: "info" },
          { title: "Submit for approval", detail: "Send the saved draft for college approval from the club page.", href: clubHref(input.club, query), tone: "info" },
          { title: "Publish and open registration", detail: "Only after approval, from the club page.", tone: "info" },
          { title: "Verify attendance", detail: "Officers verify participation on the day; feedback opens when the event is completed.", tone: "info" },
        ] },
      ],
      draft: { title: oneLine(input.title), body: [wording, input.requirements].filter(Boolean).join("\n\n").slice(0, 4000) },
      sources: ["Club record and rules", "Club events", "Club members", "College time zone"],
      assumptions: ["Venue and equipment availability are unknown until a booking is requested.", "The club rules are shown as written; they are not interpreted."],
    };
    if (!writer) preview.modelNeeded = modelNeeded;
    return preview;
  },
  write: {
    action: "save_event_draft", label: "Save private event draft", domainService: "saveEventDraft", resultHref: (ref, input) => `/clubverse/${input.club}#event-${ref}`,
    effect: "Saves one private event draft with the reviewed text; approval, venue booking and publication stay with the organizer and the college.",
    async run(scope, input, preview) {
      const ref = await changeClub(scope, { operation: "event-draft", club: input.club, title: input.title, location: input.location,
        requirements: (preview.draft?.body || input.requirements).slice(0, 4000), starts: input.starts, ends: input.ends, capacity: input.capacity, audience: input.audience });
      return { kind: "club_event", ref };
    },
  },
});

// ---- AGCM-004 Event promotion --------------------------------------------------------------------------------------

const promoInput = z.object({ club: clubId, event: eventId }).strict();
type PromoInput = z.infer<typeof promoInput>;

export const eventPromotion = defineAgent<PromoInput>({
  id: "aura.community.event-promotion", registryId: "AGCM-004", area: "community", version: 1,
  label: "Draft an event announcement",
  description: "Build an announcement from an event's own record for you to post as a club notice yourself. AURA posts nothing.",
  roles, generation: "deterministic", input: promoInput, fields: [eventClubField, eventField()],
  tools: [readClub], maxToolCalls: 1, authorize: officerOnly,
  async prepare({ call, query }, input) {
    const view = await officerView(call, input.club);
    const event = chosenEvent(view, input.event);
    const tz = view.club.timezone;
    const published = ["published", "registration_open", "registration_closed", "in_progress"].includes(event.state);
    const body = clubEventMessage({ club: view.club.name, title: event.title, when: `${formatDateTime(event.starts_at, tz)} to ${formatDateTime(event.ends_at, tz)}`,
      venue: event.location, audience: event.audience === "club" ? "club" : "institution", registrationOpen: event.state === "registration_open" });
    const seats = Math.max(0, event.capacity - (event.total ?? 0));
    return {
      summary: published
        ? `Announcement ready for ${oneLine(event.title)}. Copy it into a club notice from the club page.`
        : `Announcement drafted for ${oneLine(event.title)}, which is still ${stateText(event.state)}. Post it only after the event is published.`,
      sections: [
        { heading: "Event facts used", items: [
          { title: "Status", detail: stateText(event.state), tone: published ? "ok" : "attention" },
          { title: "Seats", detail: `${seats} of ${event.capacity} still free`, tone: seats ? "ok" : "attention" },
          { title: "Who can register", detail: event.audience === "club" ? "Club members only" : "All eligible students", tone: "info" },
        ] },
        { heading: "Posting it", items: [
          { title: "Notice audience", detail: event.audience === "club" ? "Members" : "Everyone eligible for the club", tone: "info" },
          { title: "Suggested expiry", detail: formatDate(event.ends_at, tz), tone: "info" },
          { title: "Post from the club page", detail: "Paste the text into a new club notice. AURA does not post or send it.", href: `${clubHref(input.club, query)}#event-${event.id}`, tone: "info" },
        ] },
      ],
      draft: { title: `${oneLine(event.title)} · ${formatDate(event.starts_at, tz)}`.slice(0, 120), body },
      sources: ["Club event record", "Club registrations"],
    };
  },
});

// ---- AGCM-005 Volunteer coordination ---------------------------------------------------------------------------------

const shiftInput = z.object({ club: clubId, event: eventId, minutes: count(15, 480), perShift: count(1, 20), setup: count(0, 180).default(0) }).strict();
type ShiftInput = z.infer<typeof shiftInput>;

/** Splits [start - setup, end] into shifts and spreads people evenly, avoiding back-to-back shifts where possible. */
export function planShifts(names: string[], start: Date, end: Date, minutes: number, perShift: number, setup = 0) {
  const from = start.getTime() - setup * 6e4, to = end.getTime(), step = minutes * 6e4;
  const total = Math.ceil((to - from) / step);
  if (total > 24) throw new WorkflowError("That makes more than 24 shifts. Choose longer shifts.");
  const load = new Map(names.map(name => [name, 0]));
  const shifts: { starts: Date; ends: Date; people: string[]; missing: number }[] = [];
  let previous: string[] = [];
  for (let index = 0; index < total; index++) {
    const ranked = [...names].sort((a, b) => load.get(a)! - load.get(b)! || Number(previous.includes(a)) - Number(previous.includes(b)) || a.localeCompare(b));
    const people = ranked.slice(0, perShift);
    for (const person of people) load.set(person, load.get(person)! + 1);
    shifts.push({ starts: new Date(from + index * step), ends: new Date(Math.min(to, from + (index + 1) * step)), people, missing: perShift - people.length });
    previous = people;
  }
  return { shifts, load };
}

export const volunteerShifts = defineAgent<ShiftInput>({
  id: "aura.community.volunteer-shifts", registryId: "AGCM-005", area: "community", version: 1,
  label: "Plan volunteer shifts",
  description: "Split an event into shifts and spread the club's active members across them evenly. Nobody is assigned or told until you share the plan.",
  roles, generation: "deterministic", input: shiftInput,
  fields: [eventClubField, eventField(),
    { name: "minutes", label: "Shift length in minutes", type: "number", required: true, min: 15, max: 480, example: "60" },
    { name: "perShift", label: "Volunteers per shift", type: "number", required: true, min: 1, max: 20 },
    { name: "setup", label: "Setup time before the start, in minutes", type: "number", min: 0, max: 180, hint: "Optional." }],
  tools: [readClub], maxToolCalls: 1, authorize: officerOnly,
  async prepare({ call }, input) {
    const view = await officerView(call, input.club);
    const event = chosenEvent(view, input.event);
    const tz = view.club.timezone;
    const names = activeMembers(view).map(person => person.name);
    const { shifts, load } = planShifts(names, new Date(event.starts_at), new Date(event.ends_at), input.minutes, input.perShift, input.setup);
    const short = shifts.filter(shift => shift.missing > 0).length;
    return {
      summary: `${plural(shifts.length, "shift")} of up to ${input.minutes} minutes for ${oneLine(event.title)}, ${input.perShift} per shift, shared by ${plural(names.length, "active member")}${short ? `; ${plural(short, "shift")} short of volunteers` : ""}.`,
      sections: [
        { heading: "Shifts", items: shifts.map((shift, index) => ({
          title: `Shift ${index + 1} · ${timeOnly(shift.starts, tz)} to ${timeOnly(shift.ends, tz)}`,
          detail: `${shift.people.join(", ").slice(0, 540) || "Nobody yet"}${shift.missing ? ` · needs ${shift.missing} more` : ""}`,
          tone: shift.missing ? "attention" as const : "ok" as const })) },
        { heading: "Shifts per volunteer", empty: "The club has no active members.",
          items: [...load.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 40).map(([name, n]) => ({ title: name, detail: plural(n, "shift"), tone: "info" as const })) },
      ],
      sources: ["Club event record", "Club members"],
      assumptions: ["Every active member is treated as available; check with each person before sharing the plan.",
        "Only names are used. No contact details are read or shown."],
    };
  },
});

// ---- AGCM-006 Budget proposal ----------------------------------------------------------------------------------------

const budgetInput = z.object({ club: clubId, event: eventId.optional(), items: text(3000), contingency: count(0, 50).default(10), attendees: count(1, 10000).optional() }).strict();
type BudgetInput = z.infer<typeof budgetInput>;
type Line = { description: string; category: string; quantity: number; unit: number; total: number };

/** Parses "item; category; quantity; unit cost" lines into whole-paise amounts. */
export function budgetLines(raw: string): Line[] {
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length > 30) throw new WorkflowError("List at most 30 budget items.");
  return lines.map((line, index) => {
    const parts = line.split(/[;|]/).map(part => part.trim());
    const [description, category, quantityText, unitText = ""] = parts;
    const cost = unitText.replace(/[,₹\s]/g, "").replace(/^rs\.?/i, "");
    const quantity = Number(quantityText), unit = Number(cost);
    if (parts.length !== 4 || !description || !category || !/^\d+$/.test(quantityText ?? "") || quantity < 1 || quantity > 10000
      || !/^\d+(\.\d{1,2})?$/.test(cost) || unit > 10_000_000) {
      throw new WorkflowError(`Line ${index + 1}: write it as item; category; quantity; unit cost (for example: Banner; Publicity; 2; 450).`);
    }
    const paise = Math.round(unit * 100);
    return { description: oneLine(description).slice(0, 120), category: oneLine(category).slice(0, 60), quantity, unit: paise, total: paise * quantity };
  });
}

export const budgetProposal = defineAgent<BudgetInput>({
  id: "aura.community.budget-proposal", registryId: "AGCM-006", area: "community", version: 1,
  label: "Prepare a budget estimate",
  description: "Total the items you list by category, with a contingency and a cost per attendee. It is an estimate only; no money is requested or moved.",
  roles, generation: "deterministic", input: budgetInput,
  fields: [clubField, eventField(false),
    { name: "items", label: "Budget items", type: "textarea", required: true, max: 3000, hint: "One per line: item; category; quantity; unit cost in rupees.", example: "Banner; Publicity; 2; 450\nSnacks; Food; 40; 30" },
    { name: "contingency", label: "Contingency percent", type: "number", min: 0, max: 50, hint: "Optional, 10 if left empty." },
    { name: "attendees", label: "Expected attendees", type: "number", min: 1, max: 10000, hint: "Optional. The event's capacity is used if you leave it empty." }],
  tools: [readClub], maxToolCalls: 1, authorize: officerOnly,
  async prepare({ call }, input) {
    const lines = budgetLines(input.items);
    if (!lines.length) throw new WorkflowError("List at least one budget item.");
    const view = await officerView(call, input.club);
    const event = input.event ? chosenEvent(view, input.event) : undefined;
    const subtotal = lines.reduce((sum, line) => sum + line.total, 0);
    const contingency = Math.round(subtotal * input.contingency / 100);
    const total = subtotal + contingency;
    const attendees = input.attendees ?? event?.capacity;
    const byCategory = new Map<string, number>();
    for (const line of lines) byCategory.set(line.category, (byCategory.get(line.category) ?? 0) + line.total);
    const totals: PreviewItem[] = [
      { title: "Items subtotal", detail: rupees(subtotal) },
      { title: `Contingency (${input.contingency}%)`, detail: rupees(contingency) },
      { title: "Estimated total", detail: rupees(total), tone: "info" },
    ];
    if (attendees) totals.push({ title: "Per attendee", detail: `${rupees(Math.round(total / attendees))} for ${attendees} attendees`, tone: "info" });
    const assumptions = ["Quantities and unit costs are your estimates.",
      "Nothing is requested, ordered or paid. Financial approval is a separate step with the college office."];
    if (attendees) assumptions.splice(1, 0, input.attendees ? "Cost per attendee uses the number you entered." : "Cost per attendee uses the event's full capacity.");
    return {
      summary: `Estimated total ${rupees(total)} for ${event ? oneLine(event.title) : view.club.name}: ${plural(lines.length, "item")} plus ${input.contingency}% contingency.`,
      sections: [
        { heading: "Items", items: lines.map(line => ({ title: line.description, detail: `${line.quantity} × ${rupees(line.unit)} = ${rupees(line.total)} · ${line.category}` })) },
        { heading: "By category", items: [...byCategory.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .map(([category, amount]) => ({ title: category, detail: `${rupees(amount)} · ${Math.round(amount * 100 / Math.max(subtotal, 1))}% of items` })) },
        { heading: "Totals", items: totals },
      ],
      sources: event ? ["Your budget items", "Club event record"] : ["Your budget items", "Club record"],
      assumptions,
    };
  },
});

// ---- AGCM-007 Sponsorship preparation -------------------------------------------------------------------------------

const sponsorInput = z.object({ club: clubId, event: eventId, sponsor: text(120), offer: optionalText(500), amount: count(1, 10_000_000).optional() }).strict();
type SponsorInput = z.infer<typeof sponsorInput>;

export const sponsorshipOutreach = defineAgent<SponsorInput>({
  id: "aura.community.sponsorship-outreach", registryId: "AGCM-007", area: "community", version: 1,
  label: "Draft a sponsorship letter",
  description: "Draft an outreach letter from the club's and the event's own records. Nothing is sent; outreach needs separate approval from the college.",
  roles, generation: "deterministic", input: sponsorInput,
  fields: [eventClubField, eventField(),
    { name: "sponsor", label: "Organisation to approach", type: "text", required: true, max: 120 },
    { name: "offer", label: "What the club offers", type: "textarea", max: 500, hint: "Optional, for example a stall or a logo on banners." },
    { name: "amount", label: "Support sought in rupees", type: "number", min: 1, max: 10000000, hint: "Optional." }],
  tools: [readClub], maxToolCalls: 1, authorize: officerOnly,
  async prepare({ call }, input) {
    const view = await officerView(call, input.club);
    const event = chosenEvent(view, input.event);
    const tz = view.club.timezone;
    const members = activeMembers(view).length;
    const sponsor = oneLine(input.sponsor), club = oneLine(view.club.name), title = oneLine(event.title);
    const offer = input.offer ? oneLine(input.offer) : "acknowledgement at the event and in our club notices";
    const body = [
      `Subject: Sponsorship invitation for ${title}`, "", `Dear ${sponsor} team,`, "",
      `${club} invites you to support ${title}, on ${formatDateTime(event.starts_at, tz)} at ${oneLine(event.location)}.`, "",
      `About us: ${oneLine(view.club.purpose).slice(0, 400)}`, "",
      `Expected reach: up to ${event.capacity} attendees (${event.total ?? 0} registered so far) and ${plural(members, "active club member")}. Audience: ${event.audience === "club" ? "club members" : "students of the college"}.`, "",
      `What we offer: ${offer}.`,
      ...(input.amount ? ["", `We are seeking support of ${rupees(input.amount * 100)}.`] : []), "",
      "We would be glad to share more details or answer any questions.", "", "Regards,", `${club} organizing team`,
    ].join("\n");
    return {
      summary: `Draft letter to ${sponsor} for ${title}. It stays a draft until the college approves the outreach.`,
      sections: [
        { heading: "Facts used", items: [
          { title: "Event", detail: `${title} · ${formatDateTime(event.starts_at, tz)} · ${stateText(event.state)}`, tone: event.state === "draft" ? "attention" : "info" },
          { title: "Reach", detail: `Capacity ${event.capacity} · ${event.total ?? 0} registered · ${plural(members, "active member")}` },
          { title: "Offer", detail: input.offer ? "As you described it" : "Standard acknowledgement, since you did not describe an offer", tone: input.offer ? "ok" : "attention" },
        ] },
        { heading: "Before anything is sent", items: [
          { title: "College approval", detail: "Share the draft with the college office for approval before it leaves the club. AURA does not send it.", tone: "attention" },
          { title: "No commitments", detail: "The letter promises nothing beyond what you entered; agree any terms with the college first.", tone: "info" },
        ] },
      ],
      draft: { title: `Sponsorship invitation · ${title}`.slice(0, 200), body },
      sources: ["Club record", "Club event record", "Club members", "Club registrations"],
      assumptions: ["The organisation's name, the offer and the amount are as you typed them."],
    };
  },
});

// ---- AGCM-008 Team formation ---------------------------------------------------------------------------------------

const teamInput = z.object({ skills: text(300) }).strict();
type TeamInput = z.infer<typeof teamInput>;
const terms = (value: string) => [...new Set(value.toLowerCase().split(/[,;/\n]+/).map(term => term.trim()).filter(term => term.length >= 2))].slice(0, 12);
const matched = (wanted: string[], haystack: string) => { const lower = haystack.toLowerCase(); return wanted.filter(term => lower.includes(term)); };

export const teamFormation = defineAgent<TeamInput>({
  id: "aura.community.team-formation", registryId: "AGCM-008", area: "community", version: 1,
  label: "Find collaborators",
  description: "Suggest classmates, mentors and open research teams whose shared interests match the skills you need. Only people who chose to share are included.",
  roles, generation: "deterministic", input: teamInput,
  fields: [{ name: "skills", label: "Skills or interests you need", type: "text", required: true, max: 300, hint: "Separate them with commas, for example: robotics, embedded C, design." }],
  tools: [readProfiles, readMentors, readResearch], maxToolCalls: 3,
  async prepare({ scope, call, query }, input) {
    const wanted = terms(input.skills);
    if (!wanted.length) throw new WorkflowError("Enter at least one skill or interest.");
    const student = scope.role === "student";
    const [profiles, mentors, teams] = await Promise.all([
      call(readProfiles),
      student ? call(readMentors) : Promise.resolve({ listings: [], requests: [], more: false }),
      call(readResearch),
    ]);
    const rank = <T>(rows: T[], text: (row: T) => string, name: (row: T) => string) => rows
      .map(row => ({ row, hits: matched(wanted, text(row)) })).filter(entry => entry.hits.length)
      .sort((a, b) => b.hits.length - a.hits.length || name(a.row).localeCompare(name(b.row)));
    const people = rank(profiles, row => row.interests, row => row.name).slice(0, 20);
    const guides = rank(mentors.listings, row => row.expertise, row => row.name).slice(0, 10);
    const open = rank(teams.filter(team => !team.closed && !team.joined && team.size < team.capacity), row => row.title, row => row.title).slice(0, 10);
    const sections = [
      { heading: student ? "Classmates who share these interests" : "Students who share these interests", empty: "Nobody who shares their profile with you lists these interests.",
        items: people.map(({ row, hits }) => ({ title: row.name, detail: `Interested in: ${hits.join(", ")}`, href: `/profile?${query}&student=${encodeURIComponent(row.student_id)}`, tone: "ok" as const })) },
      { heading: "Open research teams", empty: "No open research team you can join matches these skills.",
        items: open.map(({ row, hits }) => ({ title: row.title, detail: `Matches: ${hits.join(", ")} · ${row.capacity - row.size} of ${row.capacity} places free`, href: `/careers?${query}#research-teams`, tone: "info" as const })) },
    ];
    if (student) sections.splice(1, 0, { heading: "Mentors offering this expertise", empty: "No published mentor listing matches these skills.",
      items: guides.map(({ row, hits }) => ({ title: row.name, detail: `Expertise: ${hits.join(", ")}`, href: `/mentoring?${query}`, tone: "info" as const })) });
    return {
      summary: `${plural(people.length, "person", "people")}${student ? `, ${plural(guides.length, "mentor")}` : ""} and ${plural(open.length, "open research team")} match ${wanted.join(", ")}.`.slice(0, 400),
      sections,
      sources: student ? ["Profiles shared with you", "Published mentor listings", "Open research teams"] : ["Profiles shared with you", "Research teams you lead"],
      assumptions: ["Only people whose profile is shared with you and who left discovery on are included; only the matching interests are shown.",
        "Matching looks for your words in what each person wrote; it does not rate anyone's ability. Reaching out stays with you."],
    };
  },
});

export const communityAgents: CatalogAgent[] = [
  clubProposal, clubAdministration, eventPlanning, eventPromotion, volunteerShifts, budgetProposal, sponsorshipOutreach, teamFormation,
];
