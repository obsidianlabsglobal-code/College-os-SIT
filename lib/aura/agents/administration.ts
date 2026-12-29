import { z } from "zod";
import { WorkflowError } from "../../assignments";
import { placementApplicants } from "../../careers";
import { assignCase, cases, officeKinds, type CaseKind, type CaseRow } from "../../cases";
import { certificatePreview, certificates, certificateStudents, draftCertificate, kindLabel, type CertificateKind } from "../../certificates";
import { assignRequest, requests, requestStaff } from "../../connected";
import { institutionCatalog } from "../../institution";
import { standingWords } from "../../labels";
import { scheduledEnds } from "../../lifecycle";
import type { Scope } from "../../scope";
import { findStudents, studentRecords, type StudentRecord } from "../../student-records";
import {
  count, defineAgent, formatDate, optionalText, plural, type AgentTool, type CatalogAgent, type FieldOption, type PreviewItem, type PreviewSection,
} from "./types";

// AURA catalog · administration (AGOF). Agents for the institution office. Every read goes through an office reader that
// checks the caller's current office post; the only writes are a draft certificate and one reversible assignment, both
// through the existing services after the owner confirms. Issuing documents and changing anyone's access stay with people.

type Result<T extends (...args: never[]) => unknown> = Awaited<ReturnType<T>>;
const office = "Administrative office membership";
const short = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const istDate = (value: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(value);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
const open = (state: string) => state === "open" || state === "in_progress" || state === "submitted";
const certificateState = (state: string) => (state === "draft" ? "Draft" : state === "issued" ? "Issued" : "Revoked");
const caseLabel: Record<CaseKind, string> = {
  support: "Academic support", grievance: "Grievance", facility: "Estate repair", integrity: "Integrity appeal", department: "Department request",
  representation: "Student issue", letter: "Leave or permission letter", transport_incident: "Transport incident", lost_and_found: "Lost and found",
  safety: "Safety report",
};
const roleLabel: Record<string, string> = { student: "Student", faculty: "Faculty", hod: "Department head", admin: "Administration", principal: "Principal",
  transport: "Transport office", driver: "Driver" };

// ---- Shared tools (each wraps one existing office reader) --------------------------------------------------------------

const certificateList: AgentTool<Result<typeof certificates>> = {
  name: "read_certificates", domainService: "certificates", permission: office, run: ({ scope }) => certificates(scope),
};
const requestQueue: AgentTool<Result<typeof requests>> = {
  name: "read_service_requests", domainService: "requests", permission: office, run: ({ scope }) => requests(scope, "all"),
};
const unassignedRequests: AgentTool<Result<typeof requests>> = {
  name: "read_unassigned_requests", domainService: "requests", permission: office, run: ({ scope }) => requests(scope, "unassigned"),
};
const officeStaff: AgentTool<Result<typeof requestStaff>> = {
  name: "read_office_staff", domainService: "requestStaff", permission: office, run: ({ scope }) => requestStaff(scope),
};
/** Cases the office coordinates (grievances, repairs, student issues, letters, safety reports), read kind by kind. */
async function officeCases(scope: Scope) {
  return (await Promise.all(officeKinds.map(kind => cases(scope, kind)))).flat();
}
const officeCaseList: AgentTool<CaseRow[]> = {
  name: "read_office_cases", domainService: "cases", permission: `${office}, per case kind`, run: ({ scope }) => officeCases(scope),
};
const letterList: AgentTool<CaseRow[]> = {
  name: "read_office_letters", domainService: "cases", permission: office, run: ({ scope }) => cases(scope, "letter"),
};
const studentDetails: AgentTool<StudentRecord[]> = {
  name: "read_student_details", domainService: "studentRecords", permission: office, run: ({ scope }, accounts) => studentRecords(scope, accounts),
};
const placementList: AgentTool<Result<typeof placementApplicants>> = {
  name: "read_placement_applicants", domainService: "placementApplicants", permission: office, run: ({ scope }) => placementApplicants(scope),
};
const studentSearch: AgentTool<StudentRecord[]> = {
  name: "find_students", domainService: "findStudents", permission: office, run: ({ scope }, q) => findStudents(scope, q),
};

// ---- AGOF-001 Document preparation -------------------------------------------------------------------------------------

const certificateKinds = ["bonafide", "attendance", "results"] as const;
const certificateText: AgentTool<Result<typeof certificatePreview>> = {
  name: "read_certificate_text", domainService: "certificatePreview", permission: `${office}; the student is current`,
  run: ({ scope }, args) => certificatePreview(scope, args),
};
const kindSources: Record<CertificateKind, string> = { bonafide: "Current course enrolments", attendance: "Recorded class attendance", results: "Published results" };

/** AGOF-001: a certificate the office prepares, filled from the student's current records, saved only as a draft. */
export const documentPreparation = defineAgent({
  id: "aura.administration.document-preparation", registryId: "AGOF-001", area: "administration", version: 1,
  label: "Prepare a certificate",
  description: "Fill a bonafide, attendance or results certificate from a student's current records and save it as a draft for the office to check and issue.",
  roles: ["admin"], generation: "deterministic",
  input: z.object({ student: z.string().trim().min(1).max(100), kind: z.enum(certificateKinds) }).strict(),
  fields: [
    { name: "student", label: "Student", type: "select", required: true, hint: "Current students of this college.",
      options: async scope => (await certificateStudents(scope)).map(s => ({ value: s.id, label: s.name })) },
    { name: "kind", label: "Certificate", type: "select", required: true, options: certificateKinds.map(kind => ({ value: kind, label: kindLabel[kind] })) },
  ],
  tools: [certificateText, certificateList], maxToolCalls: 2,
  async prepare({ call, query }, input) {
    const [text, existing] = await Promise.all([call(certificateText, { student: input.student, kind: input.kind }), call(certificateList)]);
    const gaps = text.body.split("\n").filter(line => /no recorded classes|none published yet/.test(line)).map(line => line.replace(/^•\s*/, ""));
    const earlier = existing.filter(c => c.student_id === input.student && c.kind === input.kind);
    const unissued = earlier.filter(c => c.state === "draft").length;
    const checks: PreviewItem[] = gaps.length
      ? gaps.map(line => ({ title: "Line without a supporting record", detail: short(line, 400), tone: "attention" as const }))
      : [{ title: "Every line is backed by a record", detail: `${plural(text.records, "supporting record")} found in the student's current courses.`, tone: "ok" }];
    if (unissued) checks.push({ title: "An unissued draft already exists", detail: `${plural(unissued, "draft")} of this kind still waiting on Certificates. Check it before saving another.`,
      href: `/certificates?${query}`, tone: "attention" });
    return {
      summary: `Draft ${kindLabel[input.kind].toLowerCase()} certificate for ${text.student}, built from ${plural(text.records, "current record")}. Saving keeps it as a draft; checking and issuing stay with the office.`,
      draft: { title: `${kindLabel[input.kind]} certificate · ${text.student}`, body: text.body },
      sections: [
        { heading: "Checks before issuing", items: checks },
        { heading: "Earlier certificates of this kind", empty: "None for this student.",
          items: earlier.slice(0, 10).map(c => ({ title: `${certificateState(c.state)} · ${formatDate(c.issued_at ?? c.drafted_at)}`,
            detail: c.state === "revoked" && c.revoke_reason ? `Revoked: ${short(c.revoke_reason, 200)}` : kindLabel[c.kind], href: `/certificates?${query}`, tone: "info" as const })) },
      ],
      sources: [kindSources[input.kind], "Course enrolments", "Certificates"],
      assumptions: ["The text is rebuilt from the records when you save. If a record changes before then, you will be asked to prepare it again."],
    };
  },
  write: {
    action: "draft_certificate", label: "Save as draft certificate", domainService: "draftCertificate", resultHref: () => "/certificates",
    effect: "Saves one draft certificate built from the student's current records; checking, issuing and any revocation stay with the office.",
    async run(scope, input, preview) {
      const now = await certificatePreview(scope, { student: input.student, kind: input.kind });
      if (now.body !== preview.draft?.body) throw new WorkflowError("The records changed since this preview. Prepare it again.");
      return { kind: "certificate_draft", ref: await draftCertificate(scope, { student: input.student, kind: input.kind }) };
    },
  },
});

// ---- AGOF-002 Application verification ---------------------------------------------------------------------------------

const months = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const datePattern = new RegExp(`\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b|\\b\\d{1,2}(st|nd|rd|th)?\\s+(${months})[a-z]*\\b|\\b(${months})[a-z]*\\s+\\d{1,2}\\b|\\b(today|tomorrow)\\b`, "i");
const reasonPattern = /\bfor\s+\S+|\bbecause\b|\bdue to\b|\breason\b|\bto attend\b/i;
const medicalPattern = /\b(medical|illness|ill|sick|fever|hospital|surgery|injury|doctor)\b/i;
const medicalProof = /\b(medical certificate|doctor'?s (note|certificate)|prescription|discharge summary|fitness certificate)\b/i;
export const minimumStatement = 80;

/** What a pending leave or permission letter is missing, by fixed rules on its text. */
export function letterGaps(text: string) {
  const gaps: string[] = [];
  if (!datePattern.test(text)) gaps.push("no date or period");
  if (!reasonPattern.test(text)) gaps.push("no reason stated");
  if (medicalPattern.test(text) && !medicalProof.test(text)) gaps.push("medical reason without a medical certificate mentioned");
  return gaps;
}

function studentGaps(record: StudentRecord | undefined, details: boolean) {
  if (!record) return ["student record unavailable"];
  const gaps: string[] = [];
  if (!record.current) gaps.push("no longer a current student");
  if (details && !record.usn) gaps.push("USN not recorded");
  if (details && record.semester === null) gaps.push("semester not recorded");
  if (details && !record.phone) gaps.push("phone not recorded");
  return gaps;
}

const checked = (title: string, gaps: string[], complete: string, href: string): PreviewItem =>
  gaps.length ? { title: short(title, 200), detail: short(`Missing: ${gaps.join("; ")}.`, 580), href, tone: "attention" } : { title: short(title, 200), detail: short(complete, 580), href, tone: "ok" };
const missingFirst = (items: PreviewItem[]) => [...items].sort((a, b) => Number(b.tone === "attention") - Number(a.tone === "attention"));

/** AGOF-002: pending applications the office handles, each checked against the evidence it needs. Read-only. */
export const applicationVerification = defineAgent({
  id: "aura.administration.application-verification", registryId: "AGOF-002", area: "administration", version: 1,
  label: "Check pending applications",
  description: "Check draft certificates, placement applications and leave or permission letters for missing evidence before the office acts.",
  roles: ["admin"], generation: "deterministic",
  input: z.object({}).strict(), fields: [],
  tools: [certificateList, placementList, letterList, studentDetails], maxToolCalls: 4,
  async prepare({ call, query }) {
    const [all, applicants, letters] = await Promise.all([call(certificateList), call(placementList), call(letterList)]);
    const drafts = all.filter(c => c.state === "draft");
    const pending = applicants.filter(a => a.state === "submitted" || a.state === "shortlisted");
    const ids = [...new Set([...drafts.map(c => c.student_id), ...pending.map(a => a.student_id)])];
    const records = new Map((ids.length ? await call(studentDetails, ids.slice(0, 200)) : []).map(r => [r.account_id, r]));
    const certificateItems = drafts.map(c => {
      const gaps = studentGaps(records.get(c.student_id), false);
      if (!c.sources.length) gaps.push("no supporting records listed");
      if (/no recorded classes/.test(c.body)) gaps.push("a course has no recorded attendance");
      if (/none published yet/.test(c.body)) gaps.push("no published results");
      return checked(`${kindLabel[c.kind]} certificate · ${c.student}`, gaps, `Evidence complete: ${plural(c.sources.length, "supporting record")}.`, `/certificates?${query}`);
    });
    const placementItems = pending.map(a => {
      const gaps = studentGaps(records.get(a.student_id), true);
      const length = a.statement.trim().length;
      if (length < minimumStatement) gaps.push(`statement is short (${length} of at least ${minimumStatement} characters)`);
      return checked(`${a.name} · ${a.title}`, gaps, `Evidence complete · ${a.state}.`, `/careers?${query}`);
    });
    const letterItems = letters.filter(l => open(l.state)).map(l =>
      checked(`${l.opener} · ${short(l.title, 120)}`, letterGaps(`${l.title}\n${l.body}`), `Date and reason stated · ${l.assignee ? `with ${l.assignee}` : "nobody assigned"}.`,
        `/cases?${query}&kind=letter`));
    const groups = [certificateItems, placementItems, letterItems];
    const total = groups.reduce((n, g) => n + g.length, 0);
    const flagged = groups.reduce((n, g) => n + g.filter(i => i.tone === "attention").length, 0);
    return {
      summary: total
        ? `${flagged} of ${plural(total, "pending application")} ${flagged === 1 ? "is" : "are"} missing evidence (${plural(certificateItems.length, "draft certificate")}, ${plural(placementItems.length, "placement application")}, ${plural(letterItems.length, "letter")}).`
        : "No application is waiting for the office.",
      sections: [
        { heading: "Draft certificates waiting to be issued", items: missingFirst(certificateItems).slice(0, 40), empty: "No draft certificate is waiting." },
        { heading: "Placement applications awaiting a decision", items: missingFirst(placementItems).slice(0, 40), empty: "No placement application is waiting." },
        { heading: "Leave and permission letters to handle", items: missingFirst(letterItems).slice(0, 40), empty: "No open letter." },
      ],
      sources: ["Draft certificates", "Placement applications", "Student records", "Leave and permission letters"],
      assumptions: [
        "A certificate needs a current student and a supporting record behind every line.",
        `A placement application needs a current student with USN, semester and phone recorded, and a statement of at least ${minimumStatement} characters.`,
        "A letter needs a date or period and a reason; a medical reason needs a medical certificate mentioned. These are checks on the text only.",
        "This only flags gaps. Issuing, shortlisting and deciding stay with the office.",
      ],
    };
  },
});

// ---- AGOF-003 Request routing ------------------------------------------------------------------------------------------

/** Fixed keyword rules from a request's text to the office desk that usually handles it, first match wins. */
export const desks: { office: string; pattern: RegExp; note?: string }[] = [
  { office: "Transport office", pattern: /\b(bus|buses|route|transport|driver|pickup|pick-up)\b/i,
    note: "Bus and transport matters belong to the transport office; the assignee passes it on." },
  { office: "Fees and accounts", pattern: /\b(fee|fees|payment|paid|refund|receipt|challan|scholarship|dues)\b/i },
  { office: "Examinations", pattern: /\b(exam|exams|examination|hall ticket|admit card|revaluation|result|results|marks card)\b/i },
  { office: "Certificates and letters", pattern: /\b(certificate|bonafide|transcript|letter|noc|conduct|migration)\b/i },
  { office: "Student records", pattern: /\b(usn|record|records|name change|phone|address|id card|identity card|date of birth)\b/i },
  { office: "Estate and facilities", pattern: /\b(repair|broken|leak|leaking|fan|light|lights|wifi|wi-fi|projector|toilet|water|classroom)\b/i },
];
const caseDesk: Partial<Record<CaseKind, string>> = { grievance: "Grievance cell", facility: "Estate and facilities", representation: "Student affairs",
  letter: "Certificates and letters", safety: "Safety" };
export function deskFor(text: string): { office: string; note?: string } {
  return desks.find(desk => desk.pattern.test(text)) ?? { office: "General office" };
}

type Staff = { id: string; name: string };
/** Least open work first, then most experience with the same desk, then name: one deterministic choice. */
export function rankStaff(staff: Staff[], load: Map<string, number>, experience: Map<string, number>) {
  return [...staff].sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || (experience.get(b.id) ?? 0) - (experience.get(a.id) ?? 0)
    || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

type Routable = { key: string; label: string; detail: string; desk: string; note?: string; href: string; created: Date };
type Queue = { all: Result<typeof requests>; unassigned: Result<typeof requests>; staff: Staff[]; cases: CaseRow[] };

function routing(data: Queue, query: string) {
  const items: Routable[] = [
    ...data.unassigned.map(r => {
      const desk = deskFor(r.description);
      return { key: `request:${r.id}`, label: `Request from ${r.student}`, detail: short(oneLine(r.description), 160), desk: desk.office, note: desk.note,
        href: `/requests?${query}&view=unassigned`, created: new Date(r.created_at) };
    }),
    ...data.cases.filter(k => open(k.state) && !k.assigned_to).map(k => ({ key: `case:${k.id}`, label: `${caseLabel[k.kind]} · ${short(k.title, 100)}`,
      detail: short(oneLine(k.body), 160), desk: caseDesk[k.kind] ?? "General office", href: `/cases?${query}&kind=${k.kind}`, created: new Date(k.created_at) })),
  ].sort((a, b) => a.created.getTime() - b.created.getTime() || a.key.localeCompare(b.key));
  const load = new Map<string, number>();
  for (const r of data.all) if (r.assigned_to && open(r.status)) load.set(r.assigned_to, (load.get(r.assigned_to) ?? 0) + 1);
  for (const k of data.cases) if (k.assigned_to && open(k.state)) load.set(k.assigned_to, (load.get(k.assigned_to) ?? 0) + 1);
  const experience = (desk: string) => {
    const seen = new Map<string, number>();
    const add = (who: string | null) => { if (who) seen.set(who, (seen.get(who) ?? 0) + 1); };
    for (const r of data.all) if (deskFor(r.description).office === desk) add(r.assigned_to);
    for (const k of data.cases) if ((caseDesk[k.kind] ?? "General office") === desk) add(k.assigned_to);
    return seen;
  };
  const suggest = (item: Routable) => {
    const seen = experience(item.desk);
    const [first] = rankStaff(data.staff, load, seen);
    return first ? { person: first, open: load.get(first.id) ?? 0, similar: seen.get(first.id) ?? 0 } : null;
  };
  return { items, load, suggest };
}

async function loadQueue(scope: Scope): Promise<Queue> {
  const [all, unassigned, staff, office] = await Promise.all([requests(scope, "all"), requests(scope, "unassigned"), requestStaff(scope), officeCases(scope)]);
  return { all, unassigned, staff, cases: office };
}

const itemKey = z.string().trim().max(60).regex(/^(request|case):[0-9a-f-]{36}$/i, "Choose a request or case from the list.");

/** AGOF-003: recommends the desk and person for an unassigned request or case; confirming assigns that one item. */
export const requestRouting = defineAgent({
  id: "aura.administration.request-routing", registryId: "AGOF-003", area: "administration", version: 1,
  label: "Route a request",
  description: "Suggest the responsible office and the staff member with the least open work for an unassigned request or case, then assign the one you choose.",
  roles: ["admin"], generation: "deterministic",
  input: z.object({ item: itemKey, assignee: optionalText(100) }).strict(),
  fields: [
    { name: "item", label: "Request or case to route", type: "select", required: true, hint: "Unassigned service requests and office cases, oldest first.",
      options: async scope => routing(await loadQueue(scope), "").items.slice(0, 100)
        .map<FieldOption>(i => ({ value: i.key, label: short(`${i.label}: ${i.detail}`, 120) })) },
    { name: "assignee", label: "Assign to someone else (optional)", type: "select", hint: "Leave empty to use the suggestion.",
      options: async scope => (await requestStaff(scope)).map(s => ({ value: s.id, label: s.name })) },
  ],
  tools: [requestQueue, unassignedRequests, officeStaff, officeCaseList], maxToolCalls: 4,
  async prepare({ call, query }, input) {
    const [all, unassigned, staff, office] = await Promise.all([call(requestQueue), call(unassignedRequests), call(officeStaff), call(officeCaseList)]);
    const { items, load, suggest } = routing({ all, unassigned, staff, cases: office }, query);
    const chosen = items.find(i => i.key.toLowerCase() === input.item.toLowerCase());
    if (!chosen) throw new WorkflowError("Choose a request or case that is still unassigned.");
    const suggestion = suggest(chosen);
    const person = input.assignee ? staff.find(s => s.id === input.assignee) : suggestion?.person;
    if (!person) throw new WorkflowError(input.assignee ? "Choose an active office staff member." : "No active office staff member can take this.");
    const why = input.assignee || !suggestion ? "chosen by you"
      : `fewest open items (${suggestion.open})${suggestion.similar ? `, ${plural(suggestion.similar, "similar item")} handled before` : ""}`;
    const others = items.filter(i => i !== chosen);
    return {
      summary: `Assign "${short(chosen.detail || chosen.label, 80)}" to ${person.name} (${chosen.desk}). ${plural(others.length, "other unassigned item")} listed with a suggested office.`,
      sections: [
        { heading: "Proposed assignment", items: [
          { title: `Assign to ${person.name}`, detail: `${chosen.label} · ${chosen.desk} · ${why}`, href: chosen.href, tone: "info" },
          ...(chosen.note ? [{ title: "Belongs elsewhere", detail: chosen.note, tone: "attention" as const }] : []),
        ] },
        { heading: "Other unassigned requests and cases", empty: "Nothing else is waiting for an owner.",
          items: others.slice(0, 40).map(i => {
            const s = suggest(i);
            return { title: i.label, detail: `${i.desk} · suggested ${s ? s.person.name : "nobody available"} · waiting since ${formatDate(i.created)}`, href: i.href, tone: "attention" as const };
          }) },
        { heading: "Open work per office staff member", empty: "No active office staff.",
          items: staff.slice(0, 40).map(s => ({ title: s.name, detail: `${plural(load.get(s.id) ?? 0, "open item")} assigned`, tone: "info" as const })) },
      ],
      sources: ["Service requests", "Office cases", "Office staff"],
      assumptions: [
        "The office is suggested from fixed keywords in the request (fees, exams, certificates, records, repairs, buses) or from the case kind.",
        "Workload counts the open requests and office cases each person is assigned. The person can reassign or hand it back later.",
      ],
    };
  },
  write: {
    action: "assign_item", label: "Save assignment to this person", domainService: "assignRequest / assignCase", resultHref: () => "/requests",
    effect: "Assigns the one chosen request or case to the named office staff member; it can be reassigned later, and resolving or declining it stays with that person.",
    async run(scope, input, preview) {
      const data = await loadQueue(scope);
      const { items, suggest } = routing(data, "");
      const chosen = items.find(i => i.key.toLowerCase() === input.item.toLowerCase());
      if (!chosen) throw new WorkflowError("This item was assigned or closed since the preview. Prepare it again.");
      const target = input.assignee ? data.staff.find(s => s.id === input.assignee) : suggest(chosen)?.person;
      if (!target || preview.sections[0]?.items[0]?.title !== `Assign to ${target.name}`)
        throw new WorkflowError("The office workload changed since this preview. Prepare it again.");
      const split = chosen.key.indexOf(":");
      const [kind, id] = [chosen.key.slice(0, split), chosen.key.slice(split + 1)];
      if (kind === "request") await assignRequest(scope, id, target.id);
      else await assignCase(scope, { case: id, assignee: target.id });
      return { kind: kind === "request" ? "service_request" : "case", ref: id };
    },
  },
});

// ---- AGOF-004 Records assistant ----------------------------------------------------------------------------------------

/** AGOF-004: finds the students, certificates, requests and letters matching a name, email or USN, linked where the office opens them. */
export const recordsAssistant = defineAgent({
  id: "aura.administration.records-assistant", registryId: "AGOF-004", area: "administration", version: 1,
  label: "Find records",
  description: "Search by a student's name, email or USN and get links to their student record, certificates, service requests and letters.",
  roles: ["admin"], generation: "deterministic",
  input: z.object({ search: z.string().trim().min(2).max(80) }).strict(),
  fields: [{ name: "search", label: "Name, email or USN", type: "text", required: true, min: 2, max: 80, placeholder: "e.g. 1SI24EC001" }],
  tools: [studentSearch, certificateList, requestQueue, letterList], maxToolCalls: 4,
  async prepare({ call, query }, input) {
    const [students, all, queue, letters] = await Promise.all([call(studentSearch, input.search), call(certificateList), call(requestQueue), call(letterList)]);
    const term = input.search.toLowerCase();
    const ids = new Set(students.map(s => s.account_id));
    const names = new Set(students.map(s => s.name.toLowerCase()));
    const has = (...values: (string | null | undefined)[]) => values.some(v => v?.toLowerCase().includes(term));
    const certs = all.filter(c => ids.has(c.student_id) || has(c.student));
    const reqs = queue.filter(r => names.has(r.student.toLowerCase()) || has(r.student, r.description));
    const lets = letters.filter(l => names.has(l.opener.toLowerCase()) || has(l.opener, l.title));
    const sections: PreviewSection[] = [
      { heading: "Students", empty: "No student matches.", items: students.slice(0, 40).map(s => ({
        title: s.name,
        detail: short(`${s.current ? "Current" : "Former"} student · ${s.email} · USN ${s.usn ?? "not recorded"} · semester ${s.semester ?? "not recorded"} · ${s.sections.length ? s.sections.join(", ") : "no current section"}`, 580),
        href: `/admin/students?${query}&q=${encodeURIComponent(input.search)}&student=${encodeURIComponent(s.account_id)}`, tone: s.current ? "info" : "attention" })) },
      { heading: "Certificates", empty: "No certificate matches.", items: certs.slice(0, 40).map(c => ({
        title: `${kindLabel[c.kind]} · ${c.student}`, detail: `${certificateState(c.state)} · ${formatDate(c.issued_at ?? c.drafted_at)}`, href: `/certificates?${query}` })) },
      { heading: "Service requests", empty: "No service request matches.", items: reqs.slice(0, 40).map(r => ({
        title: `${r.student} · ${standingWords(r.status, r.withdrawn)}`, detail: `${short(oneLine(r.description), 200)} · ${formatDate(r.created_at)}${r.assignee ? ` · with ${r.assignee}` : ""}`,
        href: `/requests?${query}` })) },
      { heading: "Leave and permission letters", empty: "No letter matches.", items: lets.slice(0, 40).map(l => ({
        title: `${l.opener} · ${short(l.title, 120)}`, detail: `${standingWords(l.state, l.withdrawn)} · ${formatDate(l.created_at)}`, href: `/cases?${query}&kind=letter` })) },
    ];
    return {
      summary: `For "${short(input.search, 40)}": ${plural(students.length, "student")}, ${plural(certs.length, "certificate")}, ${plural(reqs.length, "service request")} and ${plural(lets.length, "letter")}.`,
      sections, sources: ["Student records", "Certificates", "Service requests", "Leave and permission letters"],
      assumptions: ["Matched against student names, emails and USNs, and against names and text in certificates, requests and letters. Only records the office may open are searched."],
    };
  },
});

// ---- AGOF-005 Account lifecycle ----------------------------------------------------------------------------------------

type Grant = Result<typeof institutionCatalog>["grants"][number];
const postsTool: AgentTool<Grant[]> = {
  name: "read_role_assignments", domainService: "institutionCatalog", permission: office, run: async ({ scope }) => (await institutionCatalog(scope)).grants,
};
const endsTool: AgentTool<Result<typeof scheduledEnds>> = {
  name: "read_scheduled_ends", domainService: "scheduledEnds", permission: office, run: ({ scope }) => scheduledEnds(scope),
};
const postLabel = (g: Grant) => `${roleLabel[g.role] ?? "Other post"}${g.department ? ` (${g.department})` : ""}`;

/** AGOF-005: who needs an access change, what to clear first, and an access-change request the office can use. Read-only. */
export const accountLifecycle = defineAgent({
  id: "aura.administration.account-lifecycle", registryId: "AGOF-005", area: "administration", version: 1,
  label: "Prepare access changes",
  description: "List people whose access ends soon or has ended with work still assigned, and prepare an access-change checklist and request for one person. Nothing is changed.",
  roles: ["admin"], generation: "deterministic",
  input: z.object({ person: optionalText(100), days: count(1, 90).optional() }).strict(),
  fields: [
    { name: "person", label: "Person (optional)", type: "select", hint: "Prepare a checklist and request for this person.",
      options: async scope => {
        const [catalog, ends] = await Promise.all([institutionCatalog(scope), scheduledEnds(scope)]);
        const people = new Map<string, string>();
        for (const g of catalog.grants) if (!g.ended_at && g.account_id !== scope.account) people.set(g.account_id, g.account_name);
        for (const e of ends) if (!e.done) people.set(e.account_id, e.name);
        return [...people].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)).slice(0, 300);
      } },
    { name: "days", label: "Look ahead (days)", type: "number", min: 1, max: 90, placeholder: "30" },
  ],
  tools: [endsTool, postsTool, requestQueue, officeCaseList, officeStaff], maxToolCalls: 5,
  async prepare({ call, query, now }, input) {
    const [ends, grants, queue, office, staff] = await Promise.all([call(endsTool), call(postsTool), call(requestQueue), call(officeCaseList), call(officeStaff)]);
    const days = input.days ?? 30, today = istDate(now), horizon = addDays(today, days);
    const posts = (account: string) => grants.filter(g => g.account_id === account && !g.ended_at);
    const work = (account: string) => ({ requests: queue.filter(r => r.assigned_to === account && open(r.status)).length,
      cases: office.filter(k => k.assigned_to === account && open(k.state)).length });
    const owed = (w: { requests: number; cases: number }) => w.requests + w.cases > 0;
    const workText = (w: { requests: number; cases: number }) => (owed(w) ? `${plural(w.requests, "open request")} and ${plural(w.cases, "open office case")} to reassign` : "no open work assigned");
    const setup = `/admin?${query}&view=access#schedule-end-title`;
    const pending = ends.filter(e => !e.done);
    const soon = pending.filter(e => e.ends_on <= horizon), later = pending.filter(e => e.ends_on > horizon);
    const ended = ends.filter(e => e.done).map(e => ({ e, w: work(e.account_id) }));
    const staffIds = new Set(staff.map(s => s.id));
    const orphaned = new Map<string, { name: string; requests: number; cases: number }>();
    const holder = (id: string | null, name: string | null, field: "requests" | "cases") => {
      if (!id || staffIds.has(id)) return;
      const entry = orphaned.get(id) ?? { name: name ?? "A former staff member", requests: 0, cases: 0 };
      entry[field]++;
      orphaned.set(id, entry);
    };
    for (const r of queue) if (open(r.status)) holder(r.assigned_to, r.assignee, "requests");
    for (const k of office) if (open(k.state)) holder(k.assigned_to, k.assignee, "cases");
    const sections: PreviewSection[] = [
      { heading: `Access ending in the next ${plural(days, "day")}`, empty: "No end of access is scheduled in this period.",
        items: soon.slice(0, 40).map(e => {
          const w = work(e.account_id), late = e.ends_on <= today, held = posts(e.account_id);
          return { title: `${e.name} · ${late ? "was due" : "ends"} ${formatDate(e.ends_on)}`,
            detail: short(`${held.length ? `Posts that end: ${held.map(postLabel).join(", ")}` : "No current post"} · ${short(oneLine(e.reason), 120)} · ${workText(w)}${late ? " · the scheduled end has not run yet" : ""}`, 580),
            href: setup, tone: late || owed(w) ? "attention" : "info" };
        }) },
      { heading: "Ended in the last 30 days", empty: "No scheduled end has run in the last 30 days.",
        items: ended.slice(0, 40).map(({ e, w }) => ({ title: `${e.name} · ended ${formatDate(e.ends_on)}`, detail: workText(w),
          href: w.requests ? `/requests?${query}` : w.cases ? `/cases?${query}` : setup, tone: owed(w) ? "attention" : "ok" })) },
      { heading: "Open work held by people without an office post", empty: "Every open request and office case is with a current office staff member.",
        items: [...orphaned.values()].slice(0, 40).map(o => ({ title: o.name, detail: `Reassign ${plural(o.requests, "open request")} and ${plural(o.cases, "open office case")}.`,
          href: o.requests ? `/requests?${query}` : `/cases?${query}`, tone: "attention" })) },
    ];
    if (later.length) sections.push({ heading: "Scheduled later", items: later.slice(0, 40).map(e => ({ title: `${e.name} · ends ${formatDate(e.ends_on)}`,
      detail: short(oneLine(e.reason), 200), href: setup, tone: "info" })) });
    let draft: { title: string; body: string } | undefined;
    if (input.person) {
      const held = posts(input.person), end = pending.find(e => e.account_id === input.person);
      const name = held[0]?.account_name ?? end?.name;
      if (!name) throw new WorkflowError("Choose a person who holds a post here or has a scheduled end of access.");
      const w = work(input.person), isAdmin = held.some(g => g.role === "admin");
      const current = held.length ? held.map(postLabel).join(", ") : "none";
      sections.unshift({ heading: `Access-change checklist for ${name}`, items: [
        { title: "Confirm the change with the person's department", detail: short(`Current posts: ${current}.`, 580), tone: "info" },
        { title: "Reassign their open work", detail: owed(w) ? `${plural(w.requests, "open request")} and ${plural(w.cases, "open office case")} are assigned to them.` : "Nothing is assigned to them.",
          href: w.requests ? `/requests?${query}` : `/cases?${query}`, tone: owed(w) ? "attention" : "ok" },
        isAdmin ? { title: "Administrator post", detail: "Administrator posts are ended by the platform operator, not by the office or a scheduled end.", tone: "attention" }
          : { title: end ? "End of access already scheduled" : "Choose how access ends",
            detail: end ? `Scheduled for ${formatDate(end.ends_on)}: ${short(oneLine(end.reason), 160)}. Change or cancel it on College setup if needed.`
              : "On College setup, schedule an end of access for a future date, or offboard the person now.", href: setup, tone: "info" },
        { title: "Their records stay", detail: "Ending access keeps their records and history; only posts, course rosters and mentoring end.", tone: "info" },
      ] });
      draft = { title: `Access change request · ${name}`, body: [
        "Access change request", "", `Person: ${name}`, `Current posts here: ${current}`,
        `Scheduled end of access: ${end ? `${formatDate(end.ends_on)} (${oneLine(end.reason)})` : "none scheduled"}`,
        `Open work to reassign first: ${plural(w.requests, "service request")}, ${plural(w.cases, "office case")}`,
        `Requested change: ${isAdmin ? "end of the administrator post (platform operator)" : end ? "keep or change the scheduled end" : "schedule an end of access, or offboard"}`,
        "Reason: ", "", "Prepared from current records. Nothing has changed yet; the office makes any access change on College setup.",
      ].join("\n") };
    }
    const stillOwed = ended.filter(x => owed(x.w)).length;
    return {
      summary: `${plural(soon.length, "person", "people")} ${soon.length === 1 ? "loses" : "lose"} access in the next ${plural(days, "day")}; ${stillOwed} recently ended still ${stillOwed === 1 ? "holds" : "hold"} open work; ${plural(orphaned.size, "person", "people")} without an office post ${orphaned.size === 1 ? "holds" : "hold"} open items.`,
      sections, draft, sources: ["Scheduled ends of access", "Role assignments", "Service requests", "Office cases", "Office staff"],
      assumptions: [`Looks ahead ${plural(days, "day")} from today (India time).`,
        "Read-only: nothing is changed. Scheduling, cancelling or ending access, and reassigning work, stay with the office."],
    };
  },
});

export const administrationAgents: CatalogAgent[] = [documentPreparation, applicationVerification, requestRouting, recordsAssistant, accountLifecycle];
