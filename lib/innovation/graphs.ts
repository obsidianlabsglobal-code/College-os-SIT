import { z } from "zod";
import { WorkflowError } from "../assignments";
import { clubCollaboration } from "../club-views";
import { notices } from "../connected";
import { courseResources } from "../course-delivery";
import { equityChoices, explainEligibility, opportunityLinks, opportunityReach, type ReachGroup } from "../careers";
import { mentorLinks } from "../mentor-discovery";
import { outcomeChoices, type LinkCounts, type LinkReach } from "../outcomes";
import { publishedPolicies } from "../policies";
import { researchLinks } from "../research-teams";
import { RELATED, search } from "../search";
import { verifiedOutcomeCounts } from "../student-life";
import type { AgentField, AgentItem, AgentSection } from "../aura/catalog/types";
import type { Scope } from "../scope";
import { defineExperiment, type Comparison, type Experiment, type ExperimentContext, type ExperimentResult, type Guardrail, type Metric, type Visual } from "./types";
import { viewerLocale } from "../locale-format";

// INV-001, INV-002, INV-006, INV-011, INV-014: graph and network experiments. Each compares the way the college finds things
// today (keyword search, directories, notices, clubs working alone) with an explicit link graph built from records the caller
// may already read. Results hold counts and rates only; a measurement never proves a hypothesis.

export const minimumGroup = 5;
const unavailable = () => new WorkflowError("This experiment is unavailable in this workspace.");
const percent = (part: number, whole: number) => whole ? Math.round(1000 * part / whole) / 10 : null;
const ratio = (part: number, whole: number) => whole ? Math.round(10 * part / whole) / 10 : null;
const metric = (value: number | null, unit: string, detail: string): Metric => ({ value, unit, detail: detail.slice(0, 300) });
const hidden = (detail = `Hidden until at least ${minimumGroup} people take part, so no one can be singled out.`) => metric(null, "", detail);
const cut = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
const optionalId = z.uuid().optional();
const departmentField: AgentField = { name: "department", label: "Department", kind: "select", optionsFrom: "departments",
  help: "Leave as Any for the whole college. A department head measures their own department." };
const departmentOptions = async (scope: Scope) => ({ departments: (await equityChoices(scope)).departments.map(row => ({ value: row.id, label: row.name })) });

/** A department head always measures one of their own departments; others may leave it open. */
async function departmentFor(context: ExperimentContext, chosen: string | undefined) {
  if (chosen || context.scope.role !== "hod") return chosen ?? null;
  const own = await context.call("equity_choices", () => equityChoices(context.scope));
  if (!own.departments.length) throw unavailable();
  return own.departments[0].id;
}
/** Computed privacy check: no participant's account identifier appears anywhere in the result. */
function noIdentifiers(result: Omit<ExperimentResult, "guardrails">, accounts: string[]): Guardrail {
  const text = JSON.stringify(result);
  const leaked = accounts.filter(account => text.includes(account)).length;
  return { label: "No names or account identifiers leave the aggregate", ok: leaked === 0,
    detail: leaked ? `${leaked} identifiers were found in the result.` : "Checked every number, label and row in this result against the participants' accounts." };
}
const add = (a: LinkReach, b: LinkReach): LinkReach => ({ reached: a.reached + b.reached, relevant: a.relevant + b.relevant, verified: a.verified + b.verified });
function total(parts: LinkCounts[]): LinkCounts {
  return parts.reduce((sum, part) => ({ participants: Math.max(sum.participants, part.participants), verified: sum.verified + part.verified,
    keyword: add(sum.keyword, part.keyword), graph: add(sum.graph, part.graph), chain: add(sum.chain, part.chain), directory: add(sum.directory, part.directory) }));
}
/** Design Bible rows 323 and 336: each way of finding things flows into each kind of connection; the bright core is what became verified. */
function linkRiver(title: string, ways: [string, "keyword" | "graph" | "chain" | "directory"][], kinds: [string, LinkCounts][], note: string): Visual {
  return { kind: "river", title, note, strongLabel: "Became a verified connection",
    flows: ways.flatMap(([way, key]) => kinds.map(([kind, counts]) => ({ from: way, to: kind, value: counts[key].reached, strong: counts[key].verified }))) };
}
async function optedInStudents(context: ExperimentContext) {
  return (await context.participants()).filter(person => person.role === "student").map(person => person.account);
}

// ---------------------------------------------------------------- INV-001

const linkInput = z.object({ department: optionalId }).strict();
const outcomeGraph = defineExperiment({
  id: "INV-001", key: "outcome-graph", label: "Institutional outcome graph",
  hypothesis: "Explicit links from courses, attained outcomes and eligibility to mentors, research and opportunities find more of the connections students actually make than keyword search.",
  baseline: "A student types their interests and finds mentors, research openings and opportunities whose text contains those words.",
  prototype: "Follows recorded links instead: the teacher of the student's course, research in a department where the student attained an outcome, and listings whose eligibility rule the student meets.",
  failureCondition: "The links find no more verified connections, and no more suggestions with a shared outcome, than keyword search.",
  roles: ["admin", "principal", "hod"],
  participation: { roles: ["student"], explanation: "Joining lets the lab count, without your name, how your courses, attained outcomes, profile interests, mentor contacts, research team places and applications connect. You can withdraw at any time and your records stop counting at once." },
  version: 1, mode: "deterministic",
  tools: ["equity_choices", "mentor_links", "research_links", "opportunity_links", "verified_outcomes"],
  fields: [departmentField], input: linkInput, options: departmentOptions,
  async measure(context, input) {
    const department = await departmentFor(context, input.department);
    const accounts = await optedInStudents(context);
    const [mentors, research, listings, outcomes] = await Promise.all([
      context.call("mentor_links", () => mentorLinks(context.scope, accounts, department)),
      context.call("research_links", () => researchLinks(context.scope, accounts, department)),
      context.call("opportunity_links", () => opportunityLinks(context.scope, accounts, department)),
      context.call("verified_outcomes", () => verifiedOutcomeCounts(context.scope, accounts, department))]);
    if (!mentors || !research || !listings || !outcomes) throw unavailable();
    const all = total([mentors, research, listings]);
    const enough = all.participants >= minimumGroup;
    const comparisons: Comparison[] = [
      { measure: "Verified connections found", better: "higher",
        baseline: enough ? metric(percent(all.keyword.verified, all.verified), "%", `${all.keyword.verified} of ${all.verified} accepted mentor contacts, research team places and offers`) : hidden(),
        prototype: enough ? metric(percent(all.graph.verified, all.verified), "%", `${all.graph.verified} of ${all.verified} reached through a recorded link`) : hidden() },
      { measure: "Suggestions with a shared outcome", better: "higher",
        baseline: enough ? metric(percent(all.keyword.relevant, all.keyword.reached), "%", `${all.keyword.relevant} of ${all.keyword.reached} keyword matches share a department or word with an attained outcome`) : hidden(),
        prototype: enough ? metric(percent(all.graph.relevant, all.graph.reached), "%", `${all.graph.relevant} of ${all.graph.reached} linked suggestions share an attained outcome`) : hidden() },
      { measure: "Suggestions that became verified connections", better: "higher",
        baseline: enough ? metric(percent(all.keyword.verified, all.keyword.reached), "%", `${all.keyword.reached} keyword matches in all`) : hidden(),
        prototype: enough ? metric(percent(all.graph.verified, all.graph.reached), "%", `${all.graph.reached} linked suggestions in all`) : hidden() },
    ];
    const kind = (title: string, counts: LinkCounts): AgentItem => ({ title,
      detail: `Keyword search: ${counts.keyword.reached} suggestions, ${counts.keyword.verified} verified · Links: ${counts.graph.reached} suggestions, ${counts.graph.verified} verified · ${counts.verified} verified in all`,
      source: "Counts across participating students" });
    const sections: AgentSection[] = enough ? [
      { heading: "By kind of connection", items: [kind("Mentors", mentors), kind("Research teams and openings", research), kind("Opportunities", listings)] },
      { heading: "Verified outcomes of participating students", items: [{ title: `${outcomes.with_any} of ${outcomes.participants} students have a verified outcome`,
        detail: `${outcomes.certificates} issued certificates · ${outcomes.milestones} accepted project milestones · ${outcomes.offers} recorded offers`, source: "Certificates, team milestones and placement records" }] },
    ] : [{ heading: "By kind of connection", items: [], empty: `Shown once at least ${minimumGroup} students have joined this pilot.` }];
    const partial = {
      summary: enough ? `Across ${all.participants} participating students, recorded links reached ${all.graph.verified} of ${all.verified} verified connections; keyword search reached ${all.keyword.verified}.`
        : `${all.participants} students have joined; at least ${minimumGroup} are needed before results are shown.`,
      comparisons, sections, sampleSize: all.participants,
      visual: enough ? linkRiver("Outcome river: how suggestions reach students", [["Keyword search", "keyword"], ["Recorded links", "graph"]],
        [["Mentors", mentors], ["Research teams", research], ["Opportunities", listings]],
        "Each band is the suggestions one way found for one kind of connection; its bright core is the ones that became verified connections.") : undefined,
      limits: ["Universal search does not list mentors or research openings today, so the keyword baseline applies its whole-word rule to the text students see in those directories.",
        "The shared-outcome measure uses the same outcome records the links use, so it favours the links; the verified-connection count is the fairer comparison.",
        "Counts show association, not cause. Whether students find better mentors or projects needs an opt-in pilot in which students rate the suggestions.",
        "Only students who joined are counted, so they may not represent everyone."],
    };
    return { ...partial, guardrails: [
      { label: "Only students who joined are counted", ok: all.participants <= accounts.length,
        detail: `${all.participants} current students counted out of ${accounts.length} who joined and have not withdrawn.` },
      { label: `At least ${minimumGroup} participants before numbers are shown`, ok: enough, detail: enough ? "Enough participants to report." : "Numbers are hidden." },
      { label: "Verified means a recorded decision", ok: true, detail: "Only accepted contact requests, current research team places and office-recorded offers count as verified." },
      noIdentifiers(partial, accounts)] };
  },
});

// ---------------------------------------------------------------- INV-002

// `shared`: readable by every role that may open this experiment's measurements (an everyone or staff policy, an
// institution-wide notice). Other sources are counted and linked, but their titles and links are withheld in the result.
type Source = { id: string; kind: "Policy" | "Notice" | "Course material"; title: string; raw: string; text: string; cite: string; href: string; versioned: boolean;
  shared: boolean; shown: string };
const norm = (text: string) => " " + text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
const date = (value: Date) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(value);
type Link = { from: Source; to: Source; reason: string };

/** Explicit links between sources: one names the other's title or record number; otherwise both use two rare terms. */
function linkSources(sources: Source[]): Link[] {
  const links: Link[] = [];
  const named = new Set<string>();
  for (const [i, a] of sources.entries()) for (const [j, b] of sources.entries()) {
    const title = norm(b.title).trim();
    if (i !== j && ((title.length >= 8 && a.text.includes(` ${title} `)) || a.raw.toLowerCase().includes(b.id.toLowerCase()))) {
      links.push({ from: a, to: b, reason: `"${cut(a.shown, 60)}" names "${cut(b.shown, 60)}"` });
      named.add(`${Math.min(i, j)}:${Math.max(i, j)}`);
    }
  }
  const frequency = new Map<string, number>();
  const rare = sources.map(source => new Set(source.text.trim().split(" ").filter(word => word.length >= 6)));
  for (const set of rare) for (const word of set) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  for (let i = 0; i < sources.length; i++) for (let j = i + 1; j < sources.length; j++) {
    if (named.has(`${i}:${j}`)) continue;
    const shared = [...rare[i]].filter(word => rare[j].has(word) && (frequency.get(word) ?? 0) <= 3);
    if (shared.length >= 2) links.push({ from: sources[i], to: sources[j], reason: sources[i].shared && sources[j].shared ? `both use the terms ${shared.slice(0, 3).join(", ")}` : "both use the same rare terms" });
  }
  return links;
}

const knowledgeInput = z.object({ query: z.string().trim().min(2, "Type at least two letters.").max(120), offering: optionalId }).strict();
const knowledgeGraph = defineExperiment({
  id: "INV-002", key: "knowledge-graph", label: "Institutional knowledge graph",
  hypothesis: "Following explicit links between approved policies, published notices and course materials reaches more of the right sources, each cited with its version, than text search alone.",
  baseline: "Universal search: the words typed are matched against the notices and policies this role may read; course materials are not searched.",
  prototype: "Starts from the sources that contain the words, then follows links where one source names another's title or record number or both use the same rare terms, only among sources this role may already read.",
  failureCondition: "The links reach no more authorized sources, or the extra sources cannot be cited with a version or date.",
  roles: ["admin", "principal", "hod"], version: 1, mode: "deterministic",
  tools: ["search", "published_policies", "published_notices", "course_resources"],
  fields: [{ name: "query", label: "Words to look for", kind: "text", required: true, max: 120 },
    { name: "offering", label: "Course materials from", kind: "select", optionsFrom: "offerings", help: "Optional. Materials are included only where this role may read them." }],
  input: knowledgeInput,
  async options(scope) { return { offerings: (await outcomeChoices(scope)).offerings.map(row => ({ value: row.id, label: row.label })) }; },
  async measure(context, input) {
    const { scope } = context;
    const [found, policies, published, materials] = await Promise.all([
      context.call("search", () => search(scope, input.query)),
      context.call("published_policies", () => publishedPolicies(scope)),
      context.call("published_notices", () => notices(scope, "published", 300)),
      input.offering ? context.call("course_resources", () => courseResources(scope, input.offering!)) : Promise.resolve(null)]);
    const sources: Source[] = [
      ...policies.map(p => ({ id: p.id, kind: "Policy" as const, title: p.title, raw: `${p.title} ${p.body}`, text: norm(`${p.title} ${p.body}`),
        cite: `Policy, version ${p.version}`, href: "/policies", versioned: p.version > 0,
        shared: p.audience !== "students", shown: p.audience !== "students" ? p.title : "A policy for students" })),
      ...published.map(n => ({ id: n.id, kind: "Notice" as const, title: n.title, raw: `${n.title} ${n.body}`, text: norm(`${n.title} ${n.body}`),
        cite: n.published_at ? `Notice, published ${date(n.published_at)}` : "Notice", href: `/notices?notice=${n.id}#notice-${n.id}`, versioned: Boolean(n.published_at),
        shared: n.audience === "Whole college", shown: n.audience === "Whole college" ? n.title : "A department or course notice" })),
      ...(materials ?? []).map(m => ({ id: m.id, kind: "Course material" as const, title: m.title, raw: `${m.title} ${m.note ?? ""}`, text: norm(`${m.title} ${m.note ?? ""}`),
        cite: `Course material, version ${m.version}`, href: `/courses/${input.offering}`, versioned: m.version > 0,
        shared: false, shown: "A course material on the chosen course" })),
    ];
    const typed = norm(input.query).trim().split(" ").filter(word => word.length > 1).slice(0, 6);
    const groups = typed.map(word => [word, ...RELATED.filter(group => group.includes(word)).flat().map(alt => norm(alt).trim())]);
    const seeds = sources.filter(source => groups.length && groups.every(group => group.some(word => source.text.includes(` ${word}`))));
    const seedIds = new Set(seeds.map(source => source.id));
    const links = linkSources(sources).filter(link => seedIds.has(link.from.id) !== seedIds.has(link.to.id));
    const linked = new Map<string, { source: Source; reason: string }>();
    for (const link of links) {
      const other = seedIds.has(link.from.id) ? link.to : link.from;
      if (!linked.has(other.id)) linked.set(other.id, { source: other, reason: link.reason });
    }
    const results = [...seeds.map(source => ({ source, reason: "Contains the words typed" })), ...linked.values()];
    const readable = new Set(sources.map(source => `${source.kind}:${source.id}`));
    const knowledgeHits = found.hits.filter(hit => hit.kind === "Notice" || hit.kind === "Policy");
    const materialCount = results.filter(row => row.source.kind === "Course material").length;
    const drawn = results.slice(0, 40), place = new Map(drawn.map((row, index) => [row.source.id, `n${index + 1}`]));
    const visual: Visual | undefined = drawn.length ? { kind: "network", title: "Knowledge constellation: sources and the links between them",
      note: "Each point is one source this role may read; a line joins two sources where one names the other or both use the same rare terms.",
      nodes: drawn.map(row => ({ id: place.get(row.source.id)!, label: cut(`${row.source.kind}: ${row.source.shown}`, 120),
        group: seedIds.has(row.source.id) ? "Contains the words" : "Reached through a link" })),
      links: links.filter(link => place.has(link.from.id) && place.has(link.to.id))
        .map(link => ({ from: place.get(link.from.id)!, to: place.get(link.to.id)!, value: 1, detail: cut(link.reason, 200) })).slice(0, 80) } : undefined;
    const partial = {
      visual,
      summary: `Search returned ${knowledgeHits.length} notices and policies for these words; following links reached ${results.length} authorized sources, ${linked.size} of them only through a link.`,
      comparisons: [
        { measure: "Authorized sources reached", better: "higher" as const,
          baseline: metric(knowledgeHits.length, "sources", "Notices and policies in universal search results"),
          prototype: metric(results.length, "sources", `${seeds.length} direct matches and ${linked.size} linked sources`) },
        { measure: "Course materials reached", better: "higher" as const,
          baseline: metric(0, "materials", "Universal search does not search course materials"),
          prototype: metric(materialCount, "materials", input.offering ? `${materials?.length ?? 0} materials this role may read on the chosen course` : "Choose a course to include its materials") },
        { measure: "Results that cite a version or date", better: "higher" as const,
          baseline: metric(percent(knowledgeHits.filter(hit => hit.kind === "Policy").length, knowledgeHits.length), "%", "Policy results show their version; notice results show no date"),
          prototype: metric(percent(results.filter(row => row.source.versioned).length, results.length), "%", "Every policy and material cites its version and every notice its publication date") },
        { measure: "Sources reached only through a link", better: "higher" as const,
          baseline: metric(0, "sources", "Search returns direct matches only"), prototype: metric(linked.size, "sources", `${links.length} links followed`) },
      ],
      sections: [
        { heading: "Results through the link graph", items: results.slice(0, 40).map(row => ({ title: cut(row.source.shown, 300), detail: cut(row.reason, 600),
          ...(row.source.shared ? { href: row.source.href } : {}), source: row.source.cite })),
          empty: "No authorized source contains these words." },
      ],
      sampleSize: sources.length,
      limits: ["Text matching only: it cannot judge whether a linked source actually answers the question. That needs people to rate results in a pilot.",
        "Course materials are linked by title and note, not by the text inside the file.",
        "Only one course's materials are included per measurement, and only where this role may read them.",
        "Measurements can be opened by the office, the principal and department heads, so titles of department, course and students-only sources are withheld; they are still counted."],
    };
    return { ...partial, guardrails: [
      { label: "Every result is a source this role may read", ok: results.every(row => readable.has(`${row.source.kind}:${row.source.id}`)),
        detail: "Sources come only from the policy, notice and course material readers for this workspace." },
      { label: "Every link has a verified source", ok: links.every(link => readable.has(`${link.from.kind}:${link.from.id}`) && readable.has(`${link.to.kind}:${link.to.id}`) && Boolean(link.reason)),
        detail: `${links.length} links checked; each records which source names the other or which terms they share.` },
      { label: "Only approved policy versions and published notices", ok: published.every(row => row.published_at !== null) && policies.every(row => row.version > 0),
        detail: "Drafts, rejected versions and unpublished notices are not read." },
      { label: "Course materials follow the course's own access", ok: input.offering ? true : null,
        detail: input.offering ? (materials?.length ? `${materials.length} materials were readable.` : "This role cannot read materials on that course, so none were included.") : "No course was chosen." }] };
  },
});

// ---------------------------------------------------------------- INV-006

type Group = { label: string; rows: ReachGroup[] };
const sum = (rows: ReachGroup[], key: keyof ReachGroup) => rows.reduce((total, row) => total + Number(row[key] ?? 0), 0);
const groupLabel = (row: ReachGroup) => `${row.department ?? "No current course"} · ${row.year ? `Year ${row.year}` : "Year not recorded"}`;
const equityInput = z.object({ listing: optionalId, department: optionalId }).strict();
const opportunityEquity = defineExperiment({
  id: "INV-006", key: "opportunity-equity", label: "Opportunity equity engine",
  hypothesis: "Telling every eligible student about an opportunity, with the reason they qualify, reaches more of them, and more evenly across departments and years, than the directory and notices do today.",
  baseline: "Listings sit in the opportunity directory for students to find, and some are mentioned in notices to a department, course or the whole college.",
  prototype: "Builds the list of eligible students for each listing from its own rule, with the same explanation the application page gives, and shows counts per department and year.",
  failureCondition: "Reach among eligible students does not improve, the gap between groups does not narrow, or the eligibility explanations disagree with the listing rule.",
  roles: ["admin", "principal", "hod"], version: 1, mode: "deterministic",
  tools: ["equity_choices", "opportunity_reach"],
  fields: [{ name: "listing", label: "Opportunity", kind: "select", optionsFrom: "listings", help: "Leave as Any for every open listing." }, departmentField],
  input: equityInput,
  async options(scope) {
    const choices = await equityChoices(scope);
    return { listings: choices.listings.map(row => ({ value: row.id, label: row.title })), departments: choices.departments.map(row => ({ value: row.id, label: row.name })) };
  },
  async measure(context, input) {
    const department = await departmentFor(context, input.department);
    const rows = await context.call("opportunity_reach", () => opportunityReach(context.scope, { listing: input.listing ?? null, department }));
    if (!rows) throw unavailable();
    const shown: Group[] = rows.filter(row => row.students >= minimumGroup).map(row => ({ label: groupLabel(row), rows: [row] }));
    const small = rows.filter(row => row.students < minimumGroup);
    if (small.length && sum(small, "students") >= minimumGroup) shown.push({ label: "Smaller groups combined", rows: small });
    const reported = shown.flatMap(group => group.rows);
    const students = sum(rows, "students"), pairs = sum(reported, "pairs"), eligible = sum(reported, "eligible");
    const rates = shown.map(group => percent(sum(group.rows, "applied"), sum(group.rows, "eligible"))).filter((rate): rate is number => rate !== null);
    const gap = rates.length >= 2 ? Math.round(10 * (Math.max(...rates) - Math.min(...rates))) / 10 : null;
    const mismatched = sum(rows, "mismatched"), checked = sum(rows, "pairs"), late = sum(rows, "applied_ineligible");
    const example = explainEligibility(true, rows.find(row => row.department)?.department ?? null);
    return {
      summary: `${students} current students and ${checked} student–listing pairs checked; ${sum(rows, "eligible")} pairs are eligible, ${sum(rows, "noticed")} of them reached by a notice today.`,
      comparisons: [
        { measure: "Eligible students told about the listing", better: "higher",
          baseline: metric(percent(sum(reported, "noticed"), eligible), "%", "Reached by a published notice naming the listing; the directory waits for students to look"),
          prototype: metric(percent(sum(reported, "explained"), eligible), "%", "On the targeted list with an explanation that agrees with the listing rule") },
        { measure: "Listings shown to students who cannot apply", better: "lower",
          baseline: metric(percent(pairs - eligible, pairs), "%", "The directory shows every open listing to every student"),
          prototype: metric(pairs ? 0 : null, "%", "The targeted list holds eligible students only") },
        { measure: "Applications among eligible students", better: "higher",
          baseline: metric(percent(sum(reported, "applied"), eligible), "%", `${sum(reported, "applied")} applications from ${eligible} eligible pairs`),
          prototype: metric(null, "%", "Needs a pilot in which the targeted list is sent") },
        { measure: "Gap in application rate between groups", better: "lower",
          baseline: metric(gap, "points", rates.length >= 2 ? `Highest minus lowest across ${rates.length} groups` : "Needs at least two groups with eligible students"),
          prototype: metric(null, "points", "Needs a pilot in which the targeted list is sent") },
      ],
      guardrails: [
        { label: "Eligibility explanation matches the listing rule", ok: mismatched === 0,
          detail: mismatched ? `${mismatched} of ${checked} pairs disagree.` : `All ${checked} pairs agree. Example: "${example}"` },
        { label: `Groups under ${minimumGroup} students are combined`, ok: shown.every(group => sum(group.rows, "students") >= minimumGroup),
          detail: `${small.length} smaller groups ${sum(small, "students") >= minimumGroup ? "combined" : "left out because they are too small even together"}.` },
        { label: "Applications come from eligible students", ok: late === 0,
          detail: late ? `${late} applications came from students who no longer meet the rule; their enrolment may have changed.` : "Every application counted meets the listing rule." },
        { label: "No names leave the aggregate", ok: true, detail: "The reader returns counts per department and year only." },
      ],
      sections: [{ heading: "By department and year", items: shown.map(group => ({ title: group.label,
        detail: `${sum(group.rows, "students")} students · ${sum(group.rows, "eligible")} eligible pairs · ${sum(group.rows, "noticed")} reached by a notice · ${sum(group.rows, "applied")} applied · ${sum(group.rows, "offered")} offers`,
        source: "Rosters, listings, notices and applications" })), empty: `No group has ${minimumGroup} or more students.` }],
      sampleSize: students,
      visual: pairs ? { kind: "funnel" as const, title: "Eligibility funnel: from every pairing to an offer",
        note: `Groups of at least ${minimumGroup} students only. Each step keeps the pairs that also passed the step before.`,
        stages: [{ label: "Student and listing pairs", value: pairs }, { label: "Eligible", value: eligible },
          { label: "Told by a notice", value: sum(reported, "noticed") }, { label: "Applied", value: sum(reported, "applied") },
          { label: "Offered", value: sum(reported, "offered") }] } : undefined,
      limits: ["Whether a student read a notice or opened the directory is not recorded, so reach today counts who could have seen a notice.",
        "Each student is counted once, under the department of most of their current courses; year comes from the recorded semester.",
        "Whether targeted messages raise applications or narrow the gap needs a pilot that sends them."],
    };
  },
});

// ---------------------------------------------------------------- INV-011

const clubInput = z.object({}).strict();
const clubGraph = defineExperiment({
  id: "INV-011", key: "club-collaboration", label: "Club collaboration graph",
  hypothesis: "Linking clubs that share members or a department leads to more shared events and projects than clubs working alone.",
  baseline: "Each club plans on its own; collaboration shows only when members of one club register for another club's event.",
  prototype: "Among clubs whose officers opted in, suggests a link between two clubs that share current members or the same department.",
  failureCondition: "Linked clubs share no more events than unlinked clubs, or officers find the links not useful.",
  roles: ["admin", "principal"],
  participation: { roles: ["student", "faculty"], explanation: "If you are a current lead or officer of a club, joining adds your club to the collaboration graph: the lab counts members your club shares with other opted-in clubs and events they attend together. Member names are never shown. Withdraw at any time." },
  version: 1, mode: "deterministic", tools: ["club_collaboration"], fields: [], input: clubInput,
  async measure(context) {
    const people = await context.participants();
    const data = await context.call("club_collaboration", () => clubCollaboration(context.scope, people));
    if (!data) throw unavailable();
    const linked = data.pairs.filter(pair => pair.shared_members > 0 || pair.same_department);
    const unlinked = data.pairs.filter(pair => !(pair.shared_members > 0 || pair.same_department));
    const sharing = (pairs: typeof data.pairs) => pairs.filter(pair => pair.shared_events > 0).length;
    const partial = {
      summary: `${data.clubs} clubs have an opted-in officer; ${linked.length} of ${data.pairs.length} club pairs would be linked, and ${sharing(data.pairs)} pairs already share an event.`,
      comparisons: [
        { measure: "Club pairs connected", better: "higher" as const,
          baseline: metric(sharing(data.pairs), "pairs", "Pairs whose members already attend each other's events"),
          prototype: metric(linked.length, "pairs", "Pairs linked by shared members or the same department") },
        { measure: "Pairs that share an event", better: "higher" as const,
          baseline: metric(percent(sharing(unlinked), unlinked.length), "%", `${sharing(unlinked)} of ${unlinked.length} unlinked pairs`),
          prototype: metric(percent(sharing(linked), linked.length), "%", `${sharing(linked)} of ${linked.length} linked pairs`) },
        { measure: "Events that drew another club's members", better: "higher" as const,
          baseline: metric(percent(data.events_shared, data.events), "%", `${data.events_shared} of ${data.events} events of opted-in clubs`),
          prototype: metric(null, "%", "Needs a pilot in which linked clubs plan events or projects together") },
      ],
      sections: [{ heading: "Suggested links", items: linked.slice(0, 40).map(pair => ({ title: `${pair.first} and ${pair.second}`,
        detail: [`${pair.shared_members} shared members`, pair.same_department ? "same department" : "", `${pair.shared_events} shared events`].filter(Boolean).join(" · "),
        source: "Club memberships, department links and event registrations" })), empty: "No two opted-in clubs share members or a department yet." }],
      sampleSize: data.clubs,
      visual: linked.length ? (() => {
        const shownPairs = linked.slice(0, 60), clubs = [...new Set(shownPairs.flatMap(pair => [pair.first, pair.second]))].slice(0, 40);
        const idOf = new Map(clubs.map((club, index) => [club, `c${index + 1}`]));
        const sharesEvent = new Set(shownPairs.filter(pair => pair.shared_events > 0).flatMap(pair => [pair.first, pair.second]));
        return { kind: "network" as const, title: "Community constellation: clubs that could work together",
          note: "Each point is an opted-in club; a line joins two clubs that share members or a department, thicker for more shared members.",
          nodes: clubs.map(club => ({ id: idOf.get(club)!, label: cut(club, 120), group: sharesEvent.has(club) ? "Already shares an event" : "No shared event yet" })),
          links: shownPairs.filter(pair => idOf.has(pair.first) && idOf.has(pair.second)).map(pair => ({ from: idOf.get(pair.first)!, to: idOf.get(pair.second)!,
            value: Math.max(1, pair.shared_members), detail: cut([`${pair.shared_members} shared members`, pair.same_department ? "same department" : "", `${pair.shared_events} shared events`].filter(Boolean).join(" · "), 200) })) };
      })() : undefined,
      limits: ["Shared events are counted from registrations; an event planned jointly but registered under one club looks the same.",
        "A link between clubs shows a possibility, not a collaboration. Whether links lead to useful shared projects needs a pilot with club officers.",
        "Only clubs whose current officers joined are included."],
    };
    return { ...partial, guardrails: [
      { label: "Only clubs whose current officers joined", ok: true, detail: `${people.length} people joined; ${data.clubs} clubs have one of them as a current lead or officer.` },
      { label: "At least two clubs to compare", ok: data.clubs >= 2, detail: data.clubs >= 2 ? "Enough clubs to form pairs." : "One club cannot form a pair yet." },
      { label: "Member counts only, never member names", ok: true, detail: "Shared members are counted; nobody is listed." },
      noIdentifiers(partial, people.map(person => person.account))] };
  },
});

// ---------------------------------------------------------------- INV-014

const network = defineExperiment({
  id: "INV-014", key: "research-industry-network", label: "Student, research and industry network",
  hypothesis: "Following authorized mentoring links to research teams and then to industry and research listings leads to more verified collaborations per suggestion than browsing the directories unlinked.",
  baseline: "Students browse the mentor directory, research openings in their departments and the opportunity directory without links between them.",
  prototype: "Suggests only what an authorized link reaches: the office-assigned mentor, research led by a mentor the student works with, and eligible industry or research listings in that research's department.",
  failureCondition: "Linked suggestions turn into verified collaborations no more often than unlinked browsing.",
  roles: ["admin", "principal", "hod"],
  participation: { roles: ["student"], explanation: "Joining lets the lab count, without your name, how your assigned mentor, mentor contacts, research team places and applications connect. You can withdraw at any time and your records stop counting at once." },
  version: 1, mode: "deterministic",
  tools: ["equity_choices", "mentor_links", "research_links", "opportunity_links"],
  fields: [departmentField], input: linkInput, options: departmentOptions,
  async measure(context, input) {
    const department = await departmentFor(context, input.department);
    const accounts = await optedInStudents(context);
    const [mentors, research, listings] = await Promise.all([
      context.call("mentor_links", () => mentorLinks(context.scope, accounts, department)),
      context.call("research_links", () => researchLinks(context.scope, accounts, department)),
      context.call("opportunity_links", () => opportunityLinks(context.scope, accounts, department))]);
    if (!mentors || !research || !listings) throw unavailable();
    const all = total([mentors, research, listings]);
    const enough = all.participants >= minimumGroup;
    const kind = (title: string, counts: LinkCounts): AgentItem => ({ title,
      detail: `Unlinked browsing: ${counts.directory.reached} suggestions, ${counts.directory.verified} verified · Linked: ${counts.chain.reached} suggestions, ${counts.chain.verified} verified`,
      source: "Counts across participating students" });
    const partial = {
      summary: enough ? `Across ${all.participants} participating students, ${all.chain.reached} linked suggestions led to ${all.chain.verified} verified collaborations; unlinked browsing offered ${all.directory.reached} for ${all.directory.verified}.`
        : `${all.participants} students have joined; at least ${minimumGroup} are needed before results are shown.`,
      comparisons: [
        { measure: "Suggestions that became verified collaborations", better: "higher" as const,
          baseline: enough ? metric(percent(all.directory.verified, all.directory.reached), "%", `${all.directory.verified} of ${all.directory.reached} directory entries`) : hidden(),
          prototype: enough ? metric(percent(all.chain.verified, all.chain.reached), "%", `${all.chain.verified} of ${all.chain.reached} linked suggestions`) : hidden() },
        { measure: "Verified collaborations on a suggested path", better: "higher" as const,
          baseline: enough ? metric(percent(all.directory.verified, all.verified), "%", `${all.verified} accepted mentor contacts, research team places and offers`) : hidden(),
          prototype: enough ? metric(percent(all.chain.verified, all.verified), "%", `${all.chain.verified} reached through an authorized link`) : hidden() },
        { measure: "Suggestions each student looks through", better: "lower" as const,
          baseline: enough ? metric(ratio(all.directory.reached, all.participants), "per student", "Every directory entry open to the student") : hidden(),
          prototype: enough ? metric(ratio(all.chain.reached, all.participants), "per student", "Only what an authorized link reaches") : hidden() },
      ],
      sections: enough ? [{ heading: "By kind of collaboration", items: [kind("Mentors", mentors), kind("Research teams and openings", research), kind("Industry and research listings", listings)] }]
        : [{ heading: "By kind of collaboration", items: [], empty: `Shown once at least ${minimumGroup} students have joined this pilot.` }],
      sampleSize: all.participants,
      visual: enough ? linkRiver("Project network: browsing compared with linked paths", [["Unlinked browsing", "directory"], ["Linked path", "chain"]],
        [["Mentors", mentors], ["Research teams", research], ["Industry and research listings", listings]],
        "Each band is the suggestions one way offered for one kind of collaboration; its bright core is the ones that became verified collaborations.") : undefined,
      limits: ["Linked students may already be more engaged, so a higher rate shows association, not cause; a pilot that offers linked suggestions to some students is needed.",
        "Industry partners are represented only through verified listings; collaborations outside the college's records are not counted.",
        "Only students who joined are counted."],
    };
    return { ...partial, guardrails: [
      { label: "Only students who joined are counted", ok: all.participants <= accounts.length,
        detail: `${all.participants} current students counted out of ${accounts.length} who joined and have not withdrawn.` },
      { label: `At least ${minimumGroup} participants before numbers are shown`, ok: enough, detail: enough ? "Enough participants to report." : "Numbers are hidden." },
      { label: "Only authorized mentoring links are followed", ok: true,
        detail: "Links come from office-assigned mentors and accepted contact requests with current memberships; ended assignments and pending requests are left out." },
      noIdentifiers(partial, accounts)] };
  },
});

export const graphExperiments: Experiment[] = [outcomeGraph, knowledgeGraph, opportunityEquity, clubGraph, network];
