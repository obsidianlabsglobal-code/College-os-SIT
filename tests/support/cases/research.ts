// Refusal cases for research, grants, publications, ideas and inventions.
import { randomUUID } from "node:crypto";
import { fixtures as f } from "../../../scripts/fixtures";
import { day, newest, on, people, type Case, type World } from "../action-cases";

const call = on("actions/research-calls.ts#researchCallAction"), feed = on("actions/research-feeds.ts#researchFeedAction"), grant = on("actions/research-grants.ts#grantAction"), opening = on("actions/research-openings.ts#researchOpeningAction"),
  team = on("actions/research-teams.ts#researchTeamAction"), record = on("actions/research-records.ts#researchRecordAction"), reference = on("actions/research-references.ts#researchReferenceAction"),
  publication = on("actions/publications.ts#publicationAction"), idea = on("actions/ventures.ts#ideaAction"), incubation = on("actions/ventures.ts#incubationAction"), invention = on("actions/ventures.ts#disclosureAction"),
  profile = on("actions/teacher-profile.ts#teacherProfileAction");
const stay = async () => undefined;
const revision = (table: string, key: string, column = "revision") => async ({ q, id }: World) => String((await q<{ n: number }>(`SELECT ${column} AS n FROM ${table} WHERE id=$1`, [id[key]]))[0]?.n);
const grants = async (world: World) => ({ application: world.id.grant, expected: await revision("grant_application", "grant")(world) });
const body = { method: "Measure", materials: "Meter", observations: "Steady", evidence: "Notebook page 2" };

export const researchCases: Case[] = [
  // A teacher's own profile: only they write it. A second teacher writes their own, so only a named entry can be refused to them.
  profile("details", "faculty", { seen: "0", designation: "Assistant Professor", department: f.department }, { makes: true, keep: stay }),
  profile("add", "faculty", { kind: "journal", title: "Refusal paper", year: "2024" }, { makes: true, keep: newest("faculty_work_item", "workItem") }),
  profile("change", "faculty", ({ id }) => ({ item: id.workItem, seen: "1", kind: "journal", title: "Refusal paper two", year: "2024" }), { others: ["faculty2"] }),
  profile("remove", "faculty", async world => ({ item: world.id.workItem, seen: await revision("faculty_work_item", "workItem")(world) }), { others: ["faculty2"] }),
  call("withdraw", "hod", ({ id }) => ({ call: id.call }), { others: ["hod2"] }),
  call("uninterest", "faculty", ({ id }) => ({ call: id.call }), { others: ["faculty2"], first: async world => { await world.send("actions/research-calls.ts#researchCallAction", "faculty", "faculty", { operation: "interest", call: world.id.call }); } }),
  feed("feed-remove", "hod", ({ id }) => ({ feed: id.feed }), { also: ["admin"], others: ["hod2"], first: async ({ q, id, who }) => {
    id.feed = randomUUID(); id.feedItem = randomUUID();
    await q("INSERT INTO research_feed (institution_id,id,department_id,label,url,added_by) VALUES ($1,$2,$3,'Refusal calls','https://example.com/refusal.xml',$4)", [f.institution, id.feed, f.department, who.hod.id]);
    await q("INSERT INTO research_feed_item (institution_id,id,department_id,feed_id,link,title) VALUES ($1,$2,$3,$4,'https://example.com/call','A call')", [f.institution, id.feedItem, f.department, id.feed]);
  } }),
  feed("suggestion-share", "hod", ({ id }) => ({ item: id.feedItem, kind: "funding", title: "A call", sponsor: "Fictional Trust", summary: "Small grants", deadline: day(20) }), { others: ["hod2"] }),
  feed("suggestion-dismiss", "hod", ({ id }) => ({ item: id.feedItem }), { others: ["hod2"] }),
  // A grant application from draft to the funder's answer
  grant("edit", "faculty", async world => ({ ...await grants(world), title: "Sensors", summary: "Cheaper sensors" }), { others: ["faculty2"], first: async world => {
    await world.send("actions/research-grants.ts#grantAction", "faculty", "faculty", { operation: "create", call: world.id.grantCall, department: f.department, title: "Sensors", summary: "Cheap sensors" });
    await newest("grant_application", "grant")(world);
  } }),
  grant("add-line", "faculty", async world => ({ ...await grants(world), category: "equipment", description: "Meters", amount: "5000" }), { others: ["faculty2"], keep: stay }),
  grant("remove-line", "faculty", async world => ({ ...await grants(world), line: "1" }), { others: ["faculty2"] }),
  grant("withdraw", "faculty", grants, { others: ["faculty2"] }),
  grant("submit", "faculty", grants, { others: ["faculty2"], keep: stay }),
  grant("return", "hod", async world => ({ ...await grants(world), note: "Add numbers" }), { others: ["hod2"] }),
  grant("approve", "hod", async world => ({ ...await grants(world), note: "Good" }), { others: ["hod2"], keep: async world => {
    await world.send("actions/research-grants.ts#grantAction", "principal", "principal", { operation: "approve", ...await grants(world), note: "Good" });
  } }),
  grant("not-award", "admin", async world => ({ ...await grants(world), note: "Next year" })),
  grant("award", "admin", async world => ({ ...await grants(world), note: "Letter 5", amount: "5000" })),
  grant("call-withdraw", "admin", ({ id }) => ({ call: id.grantCall })),
  opening("withdraw", "hod", ({ id }) => ({ project: id.project, expected: "1" }), { others: ["hod2"], first: async world => {
    await world.send("actions/research-openings.ts#researchOpeningAction", "hod", "hod", { operation: "publish", project: world.id.project, expected: "0", title: "Join us", summary: "Help build", deadline: day(20) });
  } }),
  // Student research teams
  team("enable-invites", "student2", {}, { makes: true, keep: stay }),
  team("disable-invites", "student2", {}, { makes: true }),
  team("invite", "faculty", ({ id, who }) => ({ project: id.project, student: who.student2.id }), { others: ["faculty2"], keep: stay }),
  team("accept", "student2", ({ id }) => ({ project: id.project }), { others: ["student3"] }),
  team("decline", "student2", ({ id }) => ({ project: id.project }), { others: ["student3"] }),
  team("join", "student3", ({ id }) => ({ project: id.project }), { others: [], first: async world => {
    await world.send("actions/research-openings.ts#researchOpeningAction", "hod", "hod", { operation: "publish", project: world.id.project, expected: "0", title: "Join us", summary: "Help build", deadline: day(20) });
  }, keep: stay }),
  team("leave", "student3", ({ id }) => ({ project: id.project }), { others: ["nobody"] }),
  // Experiments, outputs and what a student did
  record("experiment-revise", "faculty", async world => ({ experiment: world.id.experiment, expected: await revision("research_experiment", "experiment", "current_revision")(world), note: "Second reading", ...body }), { also: ["student"], others: ["faculty2", "student2"], first: async world => {
    await world.send("actions/research-records.ts#researchRecordAction", "faculty", "faculty", { operation: "experiment-start", project: world.id.project, title: "Run 2", ...body });
    await newest("research_experiment", "experiment")(world);
  } }),
  record("experiment-lock", "faculty", async world => ({ experiment: world.id.experiment, expected: await revision("research_experiment", "experiment", "current_revision")(world) }), { others: ["faculty2", "student"] }),
  record("output-submit", "student", ({ id }) => ({ milestone: id.researchMilestone, summary: "Our first graph" }), { others: ["student2"], first: async world => {
    await world.send("actions/planning.ts#planningAction", "faculty", "faculty", { operation: "research-milestone", project: world.id.project, title: "Graph", due: day(25) });
    await newest("research_milestone", "researchMilestone")(world);
  }, keep: newest("research_output", "output") }),
  record("output-review", "faculty", ({ id }) => ({ output: id.output, decision: "accept", note: "" }), { others: ["faculty2"] }),
  record("contribution-submit", "student", ({ id }) => ({ project: id.project, title: "Built the board", description: "Soldered it", consent: "on" }), { others: ["student2"], keep: newest("research_contribution", "contribution") }),
  record("contribution-review", "faculty", ({ id }) => ({ contribution: id.contribution, decision: "verify", note: "" }), { others: ["faculty2"] }),
  record("contribution-withdraw", "student", ({ id }) => ({ contribution: id.contribution }), { others: ["student2"] }),
  reference("remove", "faculty", ({ id }) => ({ reference: id.reference }), { others: ["faculty2"], first: async world => {
    await world.send("actions/research-references.ts#researchReferenceAction", "faculty", "faculty", { operation: "add", project: world.id.project, citation: "B. Writer, 2023", link: "" });
    await newest("research_reference", "reference")(world);
  } }),
  team("close", "faculty", ({ id }) => ({ project: id.project }), { others: ["faculty2"] }),
  publication("remove", "faculty", ({ id }) => ({ publication: id.publication }), { also: ["hod"], others: ["faculty2", "hod2"], first: async world => {
    await world.send("actions/publications.ts#publicationAction", "faculty", "faculty", { operation: "add", department: f.department, kind: "article", title: "On meters", authors: "Rao, Riya", year: "2025", venue: "Fictional Journal", identifier: "https://example.com/meters", access: "open", sharing: "institution", source: "publisher", sourceNote: "" });
    await newest("publication", "publication")(world);
  } }),
  // Ideas and incubation
  idea("respond", "student2", ({ id }) => ({ idea: id.idea2, accept: "on" }), { others: ["student3"], first: async world => {
    await world.send("actions/ventures.ts#ideaAction", "student", "student", { operation: "create", title: "Water meter", summary: "A small meter" });
    await newest("startup_idea", "idea2", "title='Water meter'")(world);
    await world.send("actions/ventures.ts#ideaAction", "student", "student", { operation: "invite", idea: world.id.idea2, email: people.student2 });
  }, keep: stay }),
  idea("contribute", "student2", ({ id }) => ({ idea: id.idea2, contribution: "Wrote the code" }), { others: ["student3"], keep: async ({ send, id }) => { await send("actions/ventures.ts#ideaAction", "student", "student", { operation: "contribute", idea: id.idea2, contribution: "Built it" }); } }),
  idea("edit", "student", async world => ({ idea: world.id.idea2, revision: await revision("startup_idea", "idea2")(world), title: "Water meter", summary: "Smaller", resources_used: "no", resources_note: "", funding_used: "no", funding_note: "", project_linked: "no", project: "" }), { others: ["student3"], keep: stay }),
  idea("share", "student", ({ id }) => ({ idea: id.idea2, mentor: "on", incubation: "on" }), { others: ["student2", "student3"], keep: stay }),
  idea("remove", "student", ({ id, who }) => ({ idea: id.idea2, account: who.student2.id }), { others: ["student3"] }),
  idea("leave", "student2", ({ id }) => ({ idea: id.idea2 }), { others: ["student3"] }),
  incubation("withdraw", "student", ({ id }) => ({ application: id.pitch }), { others: ["student2", "student3"], first: async world => {
    await world.send("actions/ventures.ts#incubationAction", "student", "student", { operation: "submit", idea: world.id.idea2, pitch: "Meters for all" });
    await newest("incubation_application", "pitch")(world);
  } }),
  incubation("review", "admin", async world => ({ application: world.id.pitch, revision: await revision("incubation_application", "pitch")(world) }), { also: ["principal"], keep: stay }),
  incubation("decide", "admin", async world => ({ application: world.id.pitch, revision: await revision("incubation_application", "pitch")(world), decision: "accepted", reason: "Clear plan" }), { also: ["principal"], keep: stay }),
  incubation("milestone", "admin", ({ id }) => ({ application: id.pitch, title: "First meter", due: day(40) }), { also: ["principal"], keep: newest("incubation_milestone", "pitchMilestone") }),
  incubation("evidence", "student", async world => ({ milestone: world.id.pitchMilestone, revision: await revision("incubation_milestone", "pitchMilestone")(world), evidence: "Photo of the meter" }), { others: ["student3"], keep: stay }),
  incubation("assess", "admin", async world => ({ milestone: world.id.pitchMilestone, revision: await revision("incubation_milestone", "pitchMilestone")(world), outcome: "met", note: "Works" }), { also: ["principal"] }),
  // Inventions
  invention("invite", "student", ({ id }) => ({ disclosure: id.invention, email: people.student2 }), { others: ["student3"], first: async world => {
    await world.send("actions/ventures.ts#disclosureAction", "student", "student", { operation: "create", title: "Meter clip", description: "Holds the meter" });
    await newest("ip_disclosure", "invention", "title='Meter clip'")(world);
  }, keep: stay }),
  invention("respond", "student2", ({ id }) => ({ disclosure: id.invention, accept: "on" }), { others: ["student3"], keep: stay }),
  invention("remove", "student", ({ id, who }) => ({ disclosure: id.invention, account: who.student2.id }), { others: ["student3"] }),
  invention("leave", "student2", ({ id }) => ({ disclosure: id.invention }), { others: ["student3"] }),
  invention("edit", "student", async world => ({ disclosure: world.id.invention, revision: await revision("ip_disclosure", "invention")(world), title: "Meter clip", description: "Holds the meter well", prior_publication: "no", publication_note: "", funding_source: "None" }), { others: ["student3"], keep: stay }),
  invention("file", "student", async world => ({ disclosure: world.id.invention, revision: await revision("ip_disclosure", "invention")(world) }), { others: ["student2", "student3"], keep: stay }),
  invention("withdraw", "student", ({ id }) => ({ disclosure: id.invention }), { others: ["student2", "student3"] }),
  invention("review", "principal", async world => ({ disclosure: world.id.invention, revision: await revision("ip_disclosure", "invention")(world) }), { keep: stay }),
  invention("decide", "principal", async world => ({ disclosure: world.id.invention, revision: await revision("ip_disclosure", "invention")(world), decision: "release", assessment: "Known already" })),
];
