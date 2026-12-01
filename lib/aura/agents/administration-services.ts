import { z } from "zod";
import { WorkflowError } from "../../assignments";
import { activeFaculty, draftExam, examIssues, examOptions, exams, examSlotContext } from "../../exams";
import { equipmentStatus, holdings, loans } from "../../operations";
import { draftPolicy, policyVersions, publishedPolicies } from "../../policies";
import type { Scope } from "../../scope";
import { count, defineAgent, formatDate, localDateTime, optionalText, plural, text, type AgentTool, type CatalogAgent, type PreviewItem,
  type PreviewSection } from "./types";
import { localeNumberFormat, viewerLocale } from "../../locale-format";

// AURA catalog · administration services (AGOF-006 to AGOF-010). Office-facing planning agents over records the office may
// already read. Everything here is computed from records and typed inputs; nothing is bought, published, issued or decided.

const unavailable = () => new WorkflowError("This AURA agent is unavailable in this workspace.");
const clip = (value: string, max: number) => value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
const lines = (value: string) => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const key = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
const STOP = new Set(["the", "and", "for", "with", "from", "into", "unit", "units", "set", "sets", "new", "of", "to", "a", "an", "in", "on", "at", "is",
  "are", "what", "how", "when", "where", "which", "who", "can", "do", "does", "my", "our", "we", "you", "be", "it", "this", "that", "there", "any", "about",
  "get", "have", "has", "will", "should", "need", "please", "tell", "me"]);
const words = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);

// ---------------------------------------------------------------------------------------------------------------------
// AGOF-006 Procurement: compare 2–5 typed quotes. Read-only: nothing is ordered or committed.

export type Quote = { vendor: string; unitPaise: number; quantity: number; deliveryDays: number; warrantyMonths: number; meetsSpec: boolean };
const rupees = localeNumberFormat({ style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (paise: number) => rupees.format(paise / 100);
const wholeNumber = (value: string, min: number, max: number) => /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max ? Number(value) : null;

// Inputs are stored as typed and parsed again on confirmation, so free-text lists are validated here but kept as text,
// and turned into records by the same pure parser wherever they are used.
type Parsed<T> = { value: T } | { error: string };
const checked = <T>(parse: (value: string) => Parsed<T>) => (value: string, ctx: z.RefinementCtx) => {
  const result = parse(value);
  if ("error" in result) ctx.addIssue({ code: "custom", message: result.error });
};
const parsed = <T>(result: Parsed<T>) => {
  if ("error" in result) throw new WorkflowError(result.error);
  return result.value;
};

export function parseQuotes(value: string): Parsed<Quote[]> {
  const rows = lines(value);
  if (rows.length < 2 || rows.length > 5) return { error: "Enter between two and five quotes, one per line." };
  const quotes: Quote[] = [];
  for (const [index, row] of rows.entries()) {
    const n = index + 1;
    const parts = row.split(/\s*[|;]\s*/);
    if (parts.length !== 6) return { error: `Quote ${n}: enter vendor; unit price; quantity; delivery days; warranty months; meets specification (yes or no).` };
    const [vendor, price, quantity, delivery, warranty, meets] = parts;
    if (!vendor || vendor.length > 120) return { error: `Quote ${n}: enter the vendor name (up to 120 characters).` };
    const cleaned = price.replace(/₹|rs\.?|inr|,|\s/gi, "");
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return { error: `Quote ${n}: enter the unit price as a number, for example 1250.50.` };
    const units = wholeNumber(quantity, 1, 100000), days = wholeNumber(delivery, 0, 365), months = wholeNumber(warranty, 0, 120);
    if (units === null) return { error: `Quote ${n}: enter a whole quantity from 1 to 100000.` };
    if (days === null) return { error: `Quote ${n}: enter delivery as whole days from 0 to 365.` };
    if (months === null) return { error: `Quote ${n}: enter warranty as whole months from 0 to 120.` };
    const answer = meets.toLowerCase();
    if (!["yes", "no", "y", "n"].includes(answer)) return { error: `Quote ${n}: say yes or no for meeting the specification.` };
    if (quotes.some(q => key(q.vendor) === key(vendor))) return { error: `Quote ${n}: ${vendor} is listed twice.` };
    quotes.push({ vendor, unitPaise: Math.round(Number(cleaned) * 100), quantity: units, deliveryDays: days, warrantyMonths: months, meetsSpec: answer.startsWith("y") });
  }
  return { value: quotes };
}

type Priced = Quote & { total: number; overBudget: boolean };
type Ranked = Priced & { score: number };
/** Deterministic scoring of the quotes that meet the specification. Price uses totals when quantities match, else unit price. */
export function compareQuotes(quotes: Quote[], weights: { price: number; delivery: number; warranty: number }, budgetPaise?: number) {
  const sameQuantity = quotes.every(q => q.quantity === quotes[0].quantity);
  const all: Priced[] = quotes.map(q => ({ ...q, total: q.unitPaise * q.quantity, overBudget: budgetPaise !== undefined && q.unitPaise * q.quantity > budgetPaise }));
  const compliant = all.filter(q => q.meetsSpec);
  const basis = (q: Priced) => sameQuantity ? q.total : q.unitPaise;
  const minPrice = Math.min(...compliant.map(basis)), minDays = Math.min(...compliant.map(q => q.deliveryDays));
  const maxWarranty = Math.max(...compliant.map(q => q.warrantyMonths));
  const sum = weights.price + weights.delivery + weights.warranty;
  const ranked: Ranked[] = compliant.map(q => {
    const price = basis(q) === 0 ? 1 : minPrice / basis(q);
    const delivery = (minDays + 1) / (q.deliveryDays + 1);
    const warranty = maxWarranty === 0 ? 1 : q.warrantyMonths / maxWarranty;
    return { ...q, score: Math.round((weights.price * price + weights.delivery * delivery + weights.warranty * warranty) / sum * 1000) / 10 };
  }).sort((a, b) => b.score - a.score || basis(a) - basis(b) || a.deliveryDays - b.deliveryDays || a.vendor.localeCompare(b.vendor));
  const byPrice = (a: Priced, b: Priced) => basis(a) - basis(b) || a.vendor.localeCompare(b.vendor);
  return { sameQuantity, ranked, lowest: [...ranked].sort(byPrice)[0] ?? null, cheapest: [...all].sort(byPrice)[0],
    rejected: all.filter(q => !q.meetsSpec).sort(byPrice), all };
}

const equipment: AgentTool<Awaited<ReturnType<typeof equipmentStatus>>> = {
  name: "read_equipment_status", domainService: "equipmentStatus", permission: "Office or department head membership",
  run: ({ scope }) => equipmentStatus(scope),
};

export const procurementComparison = defineAgent({
  id: "aura.administration.procurement-comparison", registryId: "AGOF-006", area: "administration", version: 1,
  label: "Compare purchase quotes",
  description: "Enter two to five vendor quotes and get total costs, the lowest quote that meets the specification and a weighted ranking. Nothing is bought.",
  roles: ["admin"], generation: "deterministic",
  input: z.object({
    item: text(160), quotes: z.string().max(2000).superRefine(checked(parseQuotes)),
    priceWeight: count(0, 100).default(60), deliveryWeight: count(0, 100).default(20), warrantyWeight: count(0, 100).default(20),
    budget: count(1, 1_000_000_000).optional(),
  }).strict().refine(v => v.priceWeight + v.deliveryWeight + v.warrantyWeight > 0, { message: "Give at least one weight above zero." }),
  fields: [
    { name: "item", label: "What is being bought", type: "text", required: true, max: 160, placeholder: "Digital storage oscilloscope" },
    { name: "quotes", label: "Quotes, one per line", type: "textarea", required: true, max: 2000,
      hint: "Vendor; unit price; quantity; delivery days; warranty months; meets specification (yes or no).",
      placeholder: "Vendor A; 42000; 4; 10; 24; yes", example: "Vendor A; 42000; 4; 10; 24; yes\nVendor B; 39000; 4; 14; 12; yes" },
    { name: "priceWeight", label: "Weight for price", type: "number", min: 0, max: 100, hint: "Default 60." },
    { name: "deliveryWeight", label: "Weight for delivery time", type: "number", min: 0, max: 100, hint: "Default 20." },
    { name: "warrantyWeight", label: "Weight for warranty", type: "number", min: 0, max: 100, hint: "Default 20." },
    { name: "budget", label: "Budget in rupees (optional)", type: "number", min: 1, max: 1_000_000_000 },
  ],
  tools: [equipment], maxToolCalls: 1,
  async prepare({ call, query }, input) {
    const weights = { price: input.priceWeight, delivery: input.deliveryWeight, warranty: input.warrantyWeight };
    const budgetPaise = input.budget === undefined ? undefined : input.budget * 100;
    const quotes = parsed(parseQuotes(input.quotes));
    const result = compareQuotes(quotes, weights, budgetPaise);
    const status = await call(equipment);
    const itemWords = words(input.item).filter(word => word.length >= 3 && !STOP.has(word));
    const similar = status.filter(row => itemWords.some(term => row.name.toLowerCase().includes(term))).slice(0, 20);
    const cost = (q: Priced) => `total ${money(q.total)} (${money(q.unitPaise)} × ${q.quantity})`;
    const terms = (q: Priced) => `delivery in ${plural(q.deliveryDays, "day")} · warranty ${plural(q.warrantyMonths, "month")}`;
    const notes: PreviewItem[] = [];
    if (result.lowest) notes.push({ title: "Lowest quote that meets the specification", tone: "ok",
      detail: `${result.lowest.vendor} at ${money(result.lowest.total)}${result.sameQuantity ? "" : ` (${money(result.lowest.unitPaise)} a unit)`}` });
    else notes.push({ title: "No quote meets the specification", detail: "Ask the vendors to requote against the specification before comparing.", tone: "attention" });
    if (!result.cheapest.meetsSpec) notes.push({ title: "The cheapest quote does not meet the specification",
      detail: `${result.cheapest.vendor} at ${money(result.cheapest.total)} is left out of the ranking.`, tone: "attention" });
    const top = result.ranked[0];
    if (top && result.lowest && top.vendor !== result.lowest.vendor) notes.push({ title: "The top-ranked quote is not the lowest", tone: "info",
      detail: `${top.vendor} costs ${money(top.total - result.lowest.total)} more than ${result.lowest.vendor} but scores higher on delivery or warranty.` });
    if (budgetPaise !== undefined) {
      const over = result.all.filter(q => q.overBudget);
      notes.push(over.length ? { title: "Over the budget", detail: clip(`${over.map(q => q.vendor).join(", ")} ${over.length === 1 ? "is" : "are"} above ${money(budgetPaise)}.`, 590), tone: "attention" }
        : { title: "Within the budget", detail: `Every quote is within ${money(budgetPaise)}.`, tone: "ok" });
    }
    if (!result.sameQuantity) notes.push({ title: "Quantities differ", detail: "The quotes are for different quantities, so price is compared per unit.", tone: "attention" });
    return {
      summary: clip(top ? `${plural(quotes.length, "quote")} compared for ${clip(input.item, 80)}: ${top.vendor} ranks first with ${top.score} of 100; `
        + `${result.lowest!.vendor} is the lowest that meets the specification. Nothing has been ordered.`
        : `${plural(quotes.length, "quote")} compared for ${clip(input.item, 80)}: none meets the specification. Nothing has been ordered.`, 400),
      sections: [
        { heading: "Ranking of quotes that meet the specification", empty: "No quote meets the specification.",
          items: result.ranked.map((q, index) => ({ title: `${index + 1}. ${q.vendor}`, tone: index === 0 ? "ok" as const : q.overBudget ? "attention" as const : "info" as const,
            detail: `Score ${q.score} of 100 · ${cost(q)} · ${terms(q)}${q.overBudget ? " · over budget" : ""}` })) },
        { heading: "Quotes that do not meet the specification", empty: "Every quote meets the specification.",
          items: result.rejected.map(q => ({ title: q.vendor, tone: "attention" as const, detail: `Not ranked · ${cost(q)} · ${terms(q)}` })) },
        { heading: "Notes", items: notes },
        { heading: "Current equipment with a similar name", empty: "No current equipment matches this item.",
          items: similar.map(row => ({ title: row.name, href: `/facilities?${query}`, tone: row.state === "overdue" ? "attention" as const : "info" as const,
            detail: `${row.location} · ${row.state}${row.due_on ? `, due back ${formatDate(row.due_on)}` : ""}${row.last_condition ? ` · last returned ${row.last_condition}` : ""}` })) },
      ],
      sources: ["Quotes entered by the office", "Equipment status"],
      assumptions: [
        `Weights: price ${weights.price}, delivery ${weights.delivery}, warranty ${weights.warranty}. Each quote scores 0 to 100 against the best quote on each measure.`,
        "Prices are taken as entered, including any taxes the vendor quoted.",
        "This is a comparison only. It places no order and commits no money; the purchase decision stays with the office and its approvers.",
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGOF-007 Examination planning: room by capacity and an invigilator rotation for one sitting; confirm saves a draft sitting.

const examOptionsTool: AgentTool<Awaited<ReturnType<typeof examOptions>>> = {
  name: "read_exam_options", domainService: "examOptions", permission: "Office or exam-cell duty",
  run: ({ scope }) => examOptions(scope), count: row => row?.faculty.length ?? 0,
};
const sittingsTool: AgentTool<Awaited<ReturnType<typeof exams>>> = {
  name: "read_exam_sittings", domainService: "exams", permission: "Office or exam-cell duty sees drafts; others published in scope",
  run: ({ scope }) => exams(scope),
};
const facultyTool: AgentTool<Set<string>> = {
  name: "read_active_faculty", domainService: "activeFaculty", permission: "Institution membership",
  run: ({ scope }) => activeFaculty(scope), count: set => set.size,
};
const slotTool: AgentTool<Awaited<ReturnType<typeof examSlotContext>>> = {
  name: "read_exam_slot", domainService: "examSlotContext", permission: "Office or exam-cell duty",
  run: ({ scope }, args) => examSlotContext(scope, args), count: row => row?.rooms.length ?? 0,
};

const examInput = z.object({
  offering: z.uuid(), kind: z.enum(["internal", "external"]), title: text(160), start: localDateTime, minutes: count(30, 360),
  location: optionalText(120), perInvigilator: count(10, 200).default(30), source: optionalText(300),
}).strict().refine(v => v.kind === "internal" || !!v.source, { message: "Enter the official source for an external examination.", path: ["source"] });
type ExamInput = z.infer<typeof examInput>;

const addMinutes = (local: string, minutes: number) => new Date(Date.parse(`${local}:00Z`) + minutes * 60000).toISOString().slice(0, 16);
const wallTime = (local: string, style: "full" | "time") => new Intl.DateTimeFormat(viewerLocale(),
  style === "full" ? { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" } : { timeStyle: "short", timeZone: "UTC" }).format(new Date(`${local}:00Z`));
const takenReason = { class: "a class is in the room at this time", booking: "an approved booking holds the room", exam: "another sitting uses the room" } as const;

type ExamFacts = {
  options: NonNullable<Awaited<ReturnType<typeof examOptions>>>; sittings: Awaited<ReturnType<typeof exams>>; active: Set<string>;
  slot: NonNullable<Awaited<ReturnType<typeof examSlotContext>>>;
};

/** The plan for one sitting, built only from the records read. The same function runs again on confirmation. */
export function planSitting(facts: ExamFacts, input: ExamInput, now = Date.now()) {
  const { slot } = facts;
  const end = addMinutes(input.start, input.minutes);
  const needed = Math.max(1, Math.ceil(slot.enrolled / input.perInvigilator));
  const place = input.location ? key(input.location) : null;
  const rooms = slot.rooms.filter(room => !place || key(room.location).includes(place) || key(room.name).includes(place));
  const byFit = (a: typeof rooms[number], b: typeof rooms[number]) => (a.capacity ?? 0) - (b.capacity ?? 0) || a.name.localeCompare(b.name) || a.location.localeCompare(b.location);
  const room = rooms.filter(r => !r.taken && r.capacity !== null && r.capacity >= slot.enrolled).sort(byFit)[0] ?? null;
  const unused = rooms.filter(r => r !== room).map(r => ({ room: r, reason: r.taken ? takenReason[r.taken] : r.capacity === null ? "seating capacity is not recorded"
    : r.capacity < slot.enrolled ? `seats only ${r.capacity}` : `free, seats ${r.capacity}; a closer fit was chosen` }));
  const duties = new Map<string, number>();
  for (const sitting of facts.sittings) if (sitting.state !== "cancelled" && sitting.start.getTime() > now)
    duties.set(sitting.invigilator_id, (duties.get(sitting.invigilator_id) ?? 0) + 1);
  const teachers = new Set(slot.course_teachers), busy = new Set(slot.busy_faculty);
  const people = facts.options.faculty.filter(person => facts.active.has(person.id));
  const left = people.filter(p => teachers.has(p.id) || busy.has(p.id))
    .map(p => ({ name: p.name, reason: teachers.has(p.id) ? "teaches this course" : "has a class or another sitting at this time" }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const rotation = people.filter(p => !teachers.has(p.id) && !busy.has(p.id)).map(p => ({ ...p, duties: duties.get(p.id) ?? 0 }))
    .sort((a, b) => a.duties - b.duties || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const chief = rotation[0] ?? null;
  const blockers = [
    ...(!slot.future ? ["The start time has passed. Choose a future time."] : []),
    ...(slot.section_busy ? ["The section already has a class or another sitting at this time."] : []),
    ...(!room ? [`No free room${place ? " in that location" : ""} seats all ${plural(slot.enrolled, "enrolled student")}.`] : []),
    ...(!chief ? ["No faculty member is free to invigilate at this time."] : []),
  ];
  const roomDetail = room ? `${room.name} · ${room.location} · seats ${room.capacity} for ${plural(slot.enrolled, "student")}` : "No suitable room";
  const chiefDetail = chief ? `${chief.name} · ${plural(chief.duties, "upcoming duty", "upcoming duties")} before this one` : "Nobody available";
  return { end, needed, room, roomDetail, chief, chiefDetail, assistants: rotation.slice(1, needed), rotation, left, unused, blockers };
}

type ExamReads = { options: () => Promise<ExamFacts["options"] | null>; sittings: () => Promise<ExamFacts["sittings"]>; active: () => Promise<Set<string>>;
  slot: (args: unknown) => Promise<ExamFacts["slot"] | null> };
async function readExamFacts(input: ExamInput, read: ExamReads): Promise<ExamFacts> {
  const args = { offering: input.offering, start: input.start, end: addMinutes(input.start, input.minutes) };
  const [options, sittings, active, slot] = await Promise.all([read.options(), read.sittings(), read.active(), read.slot(args)]);
  if (!options || !slot) throw unavailable();
  return { options, sittings, active, slot };
}
const directReads = (scope: Scope): ExamReads => ({ options: () => examOptions(scope), sittings: () => exams(scope), active: () => activeFaculty(scope),
  slot: args => examSlotContext(scope, args) });

export const examinationPlanning = defineAgent({
  id: "aura.administration.examination-planning", registryId: "AGOF-007", area: "administration", version: 1,
  label: "Plan an examination sitting",
  description: "Propose a room that seats every enrolled student and an invigilator rotation that avoids clashes and the course's own teachers. Confirming saves a draft sitting.",
  roles: ["admin"], generation: "deterministic",
  input: examInput,
  fields: [
    { name: "offering", label: "Course and section", type: "select", required: true,
      options: async scope => ((await examOptions(scope))?.offerings ?? []).map(row => ({ value: row.id, label: row.label })) },
    { name: "kind", label: "Kind", type: "select", required: true, options: [{ value: "internal", label: "Internal" }, { value: "external", label: "External" }] },
    { name: "title", label: "Title", type: "text", required: true, max: 160, placeholder: "Internal test 2" },
    { name: "start", label: "Starts", type: "datetime", required: true },
    { name: "minutes", label: "Length in minutes", type: "number", required: true, min: 30, max: 360, example: "90" },
    { name: "location", label: "Only rooms in (optional)", type: "text", max: 120, hint: "Part of a block or room name, for example Main block." },
    { name: "perInvigilator", label: "Students per invigilator", type: "number", min: 10, max: 200, hint: "Default 30." },
    { name: "source", label: "Official source (external only)", type: "text", max: 300 },
  ],
  tools: [examOptionsTool, sittingsTool, facultyTool, slotTool], maxToolCalls: 4,
  async authorize(scope) {
    if (!(await examOptions(scope))) throw unavailable();
  },
  async prepare({ call, query }, input) {
    const facts = await readExamFacts(input, { options: () => call(examOptionsTool), sittings: () => call(sittingsTool),
      active: () => call(facultyTool), slot: args => call(slotTool, args) });
    const plan = planSitting(facts, input);
    const { slot } = facts;
    const issues = examIssues(facts.sittings, facts.active).slice(0, 10);
    const proposed: PreviewItem[] = [
      { title: "Course", detail: `${slot.course} · ${slot.section} · ${plural(slot.enrolled, "enrolled student")}` },
      { title: "Time", detail: `${wallTime(input.start, "full")} to ${wallTime(plan.end, "time")} (${input.minutes} minutes)` },
      { title: "Room", detail: plan.roomDetail, tone: plan.room ? "ok" : "attention" },
      { title: "Chief invigilator", detail: plan.chiefDetail, tone: plan.chief ? "ok" : "attention" },
    ];
    if (plan.needed > 1) proposed.push({ title: "Additional invigilators", tone: plan.assistants.length < plan.needed - 1 ? "attention" : "info",
      detail: clip(plan.assistants.length ? `${plan.assistants.map(p => p.name).join(", ")} (record these with the exam cell; the sitting saves the chief invigilator)`
        : "Not enough free faculty for the additional invigilators.", 590) });
    for (const blocker of plan.blockers) proposed.push({ title: "Cannot be saved yet", detail: blocker, tone: "attention" });
    const sections: PreviewSection[] = [
      { heading: "Proposed sitting", items: proposed },
      { heading: "Invigilator rotation (fewest upcoming duties first)", empty: "No faculty member is free at this time.",
        items: plan.rotation.slice(0, 10).map((p, index) => ({ title: p.name, tone: index === 0 ? "ok" as const : "info" as const,
          detail: `${plural(p.duties, "upcoming duty", "upcoming duties")} · ${index === 0 ? "proposed chief invigilator" : index < plan.needed ? "proposed additional invigilator" : "reserve"}` })) },
      { heading: "Left out of the rotation", empty: "Nobody was left out.", items: plan.left.slice(0, 40).map(p => ({ title: p.name, detail: p.reason })) },
      { heading: "Other rooms considered", empty: "No other rooms match.",
        items: plan.unused.slice(0, 40).map(({ room, reason }) => ({ title: room.name, detail: `${room.location} · ${reason}`, tone: room.taken ? "attention" as const : "info" as const })) },
      { heading: "Open issues on upcoming published sittings", empty: "No upcoming published sitting has an open issue.",
        items: issues.map(row => ({ title: row.exam.title, detail: `${row.exam.course} · ${row.exam.section} · ${row.issue}`, href: `/exams?${query}`, tone: "attention" as const })) },
    ];
    return {
      summary: clip(plan.blockers.length ? `The sitting for ${slot.course} cannot be planned as asked: ${plan.blockers[0]}`
        : `${plan.room!.name} seats all ${plural(slot.enrolled, "student")}, with ${plan.chief!.name} as chief invigilator. Confirming saves a draft sitting; publishing stays with the exam cell.`, 400),
      sections,
      sources: ["Examination sittings", "Course rosters", "Rooms and their bookings", "Class timetable", "Faculty posts"],
      assumptions: [
        `One invigilator for every ${input.perInvigilator} students, so ${plural(plan.needed, "invigilator")} for this sitting.`,
        "Rooms are matched on their recorded seating capacity; the smallest free room that seats everyone is proposed.",
        "Faculty who teach any section of this course are not asked to invigilate it.",
        ...(input.location ? [`Only rooms whose name or location contains “${clip(input.location, 120)}” were considered.`] : []),
      ],
    };
  },
  write: {
    action: "draft_exam_sitting", label: "Save as draft sitting", domainService: "draftExam", resultHref: () => "/exams",
    effect: "Saves this sitting as a draft with the proposed room and chief invigilator; checking clashes again and publishing it stay with the exam cell.",
    async run(scope, input, preview) {
      const plan = planSitting(await readExamFacts(input, directReads(scope)), input);
      if (plan.blockers.length || !plan.room || !plan.chief) throw new WorkflowError(plan.blockers[0] ?? "This plan cannot be saved.");
      const shown = preview.sections.find(section => section.heading === "Proposed sitting")?.items ?? [];
      if (shown.find(item => item.title === "Room")?.detail !== plan.roomDetail || shown.find(item => item.title === "Chief invigilator")?.detail !== plan.chiefDetail)
        throw new WorkflowError("Rooms or invigilator duties changed since this plan was prepared. Prepare it again.");
      const ref = await draftExam(scope, { offering: input.offering, kind: input.kind, title: input.title, start: input.start, end: plan.end,
        room: plan.room.id, invigilator: plan.chief.id, source: input.source });
      return { kind: "exam_sitting", ref };
    },
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGOF-008 Knowledge assistant: ranked passages quoted from approved policies the caller may read. Retrieval only, no model.

const policiesTool: AgentTool<Awaited<ReturnType<typeof publishedPolicies>>> = {
  name: "read_published_policies", domainService: "publishedPolicies", permission: "Membership; audience of each approved policy",
  run: ({ scope }) => publishedPolicies(scope),
};
const stem = (word: string) => {
  for (const suffix of ["ing", "ies", "es", "ed", "s"]) if (word.endsWith(suffix) && word.length - suffix.length >= 3)
    return suffix === "ies" ? `${word.slice(0, -3)}y` : word.slice(0, -suffix.length);
  return word;
};
const terms = (value: string) => words(value).filter(word => word.length >= 3 && !STOP.has(word)).map(stem);

/** Splits a policy body into passages of at most about 500 characters (paragraphs, then sentences). */
export function passages(body: string) {
  const out: string[] = [];
  for (const paragraph of body.split(/\n\s*\n/).map(p => p.replace(/\s+/g, " ").trim()).filter(Boolean)) {
    if (paragraph.length <= 500) { out.push(paragraph); continue; }
    let chunk = "";
    for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
      if (chunk && chunk.length + sentence.length + 1 > 500) { out.push(chunk); chunk = ""; }
      chunk = chunk ? `${chunk} ${sentence}` : sentence;
    }
    if (chunk) out.push(chunk);
  }
  return out;
}

/** Scores a passage: distinct question words found, repeats (capped), words in the policy title, and adjacent word pairs. */
export function scorePassage(question: string[], passage: string, title: string) {
  const tokens = terms(passage), heading = new Set(terms(title)), unique = [...new Set(question)];
  const found = unique.filter(term => tokens.includes(term));
  if (!found.length) return { score: 0, found };
  let score = found.length * 3 + found.reduce((sum, term) => sum + Math.min(3, tokens.filter(t => t === term).length), 0)
    + unique.filter(term => heading.has(term)).length * 2;
  const pairs = new Set(tokens.slice(1).map((t, i) => `${tokens[i]} ${t}`));
  for (let i = 1; i < question.length; i++) if (pairs.has(`${question[i - 1]} ${question[i]}`)) score += 4;
  return { score, found };
}

const audienceLabel: Record<string, string> = { everyone: "everyone", staff: "staff", students: "students" };

export const policyKnowledge = defineAgent({
  id: "aura.administration.policy-knowledge", registryId: "AGOF-008", area: "administration", version: 1,
  label: "Answer from approved policies",
  description: "Ask a question and get the best matching passages from approved policies you may read, each cited with its title and version. Nothing is made up.",
  roles: ["admin", "principal", "hod", "faculty", "student"], generation: "deterministic",
  input: z.object({ question: z.string().trim().min(3).max(300) }).strict(),
  fields: [{ name: "question", label: "Your question", type: "text", required: true, max: 300, placeholder: "How do I get a bonafide letter?" }],
  tools: [policiesTool], maxToolCalls: 1,
  async prepare({ call, query }, input) {
    const policies = await call(policiesTool);
    const question = terms(input.question);
    const need = Math.min(2, new Set(question).size);
    const hits = policies.flatMap(policy => passages(policy.body).map((passage, index) => ({ policy, passage, index, ...scorePassage(question, passage, policy.title) })))
      .filter(hit => hit.found.length > 0 && hit.found.length >= need)
      .sort((a, b) => b.score - a.score || a.policy.title.localeCompare(b.policy.title) || a.index - b.index);
    const perPolicy = new Map<string, number>();
    const best = hits.filter(hit => { const n = perPolicy.get(hit.policy.id) ?? 0; perPolicy.set(hit.policy.id, n + 1); return n < 2; }).slice(0, 5);
    const cited = [...new Map(best.map(hit => [hit.policy.id, hit.policy])).values()];
    return {
      summary: best.length ? `${plural(best.length, "passage")} from ${plural(cited.length, "approved policy", "approved policies")} answer this best. Read the quoted text; nothing has been added to it.`
        : "No approved policy you can read answers this question, so nothing is offered. Ask the office.",
      sections: [
        { heading: "Best matching passages", empty: `No passage in the ${plural(policies.length, "approved policy", "approved policies")} you can read matches these words.`,
          items: best.map(hit => ({ title: clip(`${hit.policy.title} · version ${hit.policy.version}`, 200), detail: clip(hit.passage, 590), href: `/policies?${query}` })) },
        { heading: "Cited policies", empty: "No policy is cited.",
          items: cited.map(policy => ({ title: clip(policy.title, 200), href: `/policies?${query}`,
            detail: `Version ${policy.version} · approved ${formatDate(policy.approved_at)} · for ${audienceLabel[policy.audience] ?? "a named audience"}` })) },
      ],
      sources: ["Approved policies"],
      assumptions: [
        question.length ? `Matched on these words: ${clip([...new Set(question)].join(", "), 240)}.` : "The question had no specific words to match.",
        "Only the latest approved version of each policy is searched, and only policies meant for your role.",
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGOF-009 Workflow design: validate states, roles, fields and transitions; confirm saves a draft policy for approval.

const FIELD_TYPES = ["text", "long text", "number", "date", "yes or no", "choice", "file"] as const;
type Transition = { line: number; from: string; to: string; roles: string[] };
type Field = { line: number; label: string; type: string; required: boolean };

export function parseTransitions(value: string): Parsed<Transition[]> {
  const rows = lines(value);
  if (!rows.length || rows.length > 40) return { error: "Enter between one and 40 transitions, one per line." };
  const out: Transition[] = [];
  for (const [index, row] of rows.entries()) {
    const match = row.match(/^(.+?)\s*(?:->|→)\s*(.+?)(?:\s*:\s*(.*))?$/);
    if (!match) return { error: `Transition ${index + 1}: write it as From -> To : role, role.` };
    out.push({ line: index + 1, from: match[1].trim().slice(0, 80), to: match[2].trim().slice(0, 80),
      roles: (match[3] ?? "").split(",").map(r => r.trim()).filter(Boolean).map(r => r.slice(0, 60)) });
  }
  return { value: out };
}
export function parseFields(value: string): Parsed<Field[]> {
  const rows = lines(value);
  if (rows.length > 30) return { error: "Enter at most 30 form fields." };
  return { value: rows.map((row, index) => {
    const [label = "", type = "text", need = "optional"] = row.split(/\s*:\s*/);
    return { line: index + 1, label: label.slice(0, 80), type: key(type) || "text", required: /^(required|yes|mandatory)$/i.test(need.trim()) };
  }) };
}
const parseStates = (value: string): Parsed<string[]> => {
  const rows = lines(value).map(row => row.slice(0, 80));
  return rows.length < 2 || rows.length > 20 ? { error: "Enter between two and 20 states, one per line, starting with the first state." } : { value: rows };
};
const parseRoles = (value: string): Parsed<string[]> => {
  const rows = value.split(/[,\n]/).map(r => r.trim()).filter(Boolean).map(r => r.slice(0, 60));
  return !rows.length || rows.length > 10 ? { error: "Enter between one and ten roles, separated by commas." } : { value: rows };
};
const workflowInput = z.object({
  name: text(120),
  states: z.string().max(1500).superRefine(checked(parseStates)),
  roles: z.string().max(300).superRefine(checked(parseRoles)),
  transitions: z.string().max(3000).superRefine(checked(parseTransitions)),
  fields: z.string().max(2000).optional().superRefine((value, ctx) => checked(parseFields)(value ?? "", ctx)),
  audience: z.enum(["everyone", "staff", "students"]).default("staff"),
}).strict();
type WorkflowInput = z.infer<typeof workflowInput>;

/** Validates a described workflow and renders its form and transition table as plain text. Pure and deterministic. */
export function designWorkflow(raw: WorkflowInput) {
  const input = { name: raw.name, audience: raw.audience, states: parsed(parseStates(raw.states)), roles: parsed(parseRoles(raw.roles)),
    transitions: parsed(parseTransitions(raw.transitions)), fields: parsed(parseFields(raw.fields ?? "")) };
  const problems: string[] = [], notes: string[] = [];
  const states: string[] = [];
  for (const state of input.states) {
    if (states.some(s => key(s) === key(state))) problems.push(`The state “${state}” is listed twice.`);
    else states.push(state);
  }
  const canonical = new Map(states.map(s => [key(s), s]));
  const roles = new Map(input.roles.map(r => [key(r), r]));
  const start = states[0];
  const valid: Transition[] = [];
  const seen = new Set<string>();
  for (const t of input.transitions) {
    const from = canonical.get(key(t.from)), to = canonical.get(key(t.to));
    if (!from) problems.push(`Transition ${t.line} starts from “${t.from}”, which is not a listed state.`);
    if (!to) problems.push(`Transition ${t.line} goes to “${t.to}”, which is not a listed state.`);
    if (!t.roles.length) problems.push(`Transition ${t.line} (${t.from} to ${t.to}) has no role allowed to make it.`);
    for (const role of t.roles) if (!roles.has(key(role))) problems.push(`Transition ${t.line} allows “${role}”, which is not a listed role.`);
    if (!from || !to) continue;
    const id = `${key(from)} to ${key(to)}`;
    if (seen.has(id)) { problems.push(`The move from ${from} to ${to} is listed twice.`); continue; }
    seen.add(id);
    valid.push({ ...t, from, to, roles: t.roles.map(r => roles.get(key(r)) ?? r) });
  }
  const next = new Map(states.map(s => [s, valid.filter(t => t.from === s && t.to !== s).map(t => t.to)]));
  const reached = new Set([start]);
  for (const queue = [start]; queue.length;) for (const to of next.get(queue.shift()!) ?? []) if (!reached.has(to)) { reached.add(to); queue.push(to); }
  for (const state of states) if (!reached.has(state)) problems.push(`No transition reaches “${state}” from the first state, ${start}.`);
  const finals = states.filter(s => !(next.get(s) ?? []).length);
  if (!finals.length) problems.push("There is no final state: every state leads to another, so a request can never finish.");
  if (finals.includes(start)) problems.push(`The first state, ${start}, has no way forward.`);
  const finishes = new Set(finals);
  for (let changed = true; changed;) {
    changed = false;
    for (const s of states) if (!finishes.has(s) && (next.get(s) ?? []).some(to => finishes.has(to))) { finishes.add(s); changed = true; }
  }
  if (finals.length) for (const s of states) if (reached.has(s) && !finishes.has(s)) problems.push(`From “${s}” a request can never reach a final state.`);
  const used = new Set(valid.flatMap(t => t.roles.map(key)));
  for (const [k, role] of roles) if (!used.has(k)) notes.push(`${role} is listed but cannot make any transition.`);
  const fields: Field[] = [];
  for (const field of input.fields) {
    if (!field.label) { problems.push(`Form field ${field.line} has no name.`); continue; }
    if (!(FIELD_TYPES as readonly string[]).includes(field.type)) problems.push(`Form field “${field.label}” has the type “${field.type}”; use ${FIELD_TYPES.join(", ")}.`);
    if (fields.some(f => key(f.label) === key(field.label))) problems.push(`The form field “${field.label}” is listed twice.`);
    else fields.push(field);
  }
  if (!fields.length) notes.push("The form has no fields yet; requests will carry only their state.");
  const title = clip(`Workflow: ${input.name}`, 160);
  const body = [
    title,
    `For: ${input.audience}. Roles: ${input.roles.join(", ")}.`,
    `States in order: ${states.join(", ")}. A request starts at ${start} and finishes at ${finals.join(" or ") || "no final state"}.`,
    "", "Form fields:",
    ...(fields.length ? fields.map(f => `- ${f.label} (${f.type}, ${f.required ? "required" : "optional"})`) : ["- None yet"]),
    "", "Transitions (who may move a request):",
    ...valid.map(t => `- ${t.from} to ${t.to}: ${t.roles.join(", ")}`),
    "", "Drafted with AURA from the office's description. It takes effect only after the principal approves this policy version.",
  ].join("\n");
  if (body.length > 6000) problems.push("This workflow is too long to save as one policy. Shorten the names or split it into two workflows.");
  return { states, start, finals, valid, fields, problems: [...new Set(problems)], notes, title, body: body.slice(0, 6000) };
}

const versionsTool: AgentTool<Awaited<ReturnType<typeof policyVersions>>> = {
  name: "read_policy_versions", domainService: "policyVersions", permission: "Office or principal",
  run: ({ scope }) => policyVersions(scope),
};
const sameTitle = (rows: Awaited<ReturnType<typeof policyVersions>>, title: string) =>
  rows.filter(row => key(row.title) === key(title)).sort((a, b) => b.version - a.version)[0] ?? null;

export const workflowDesign = defineAgent({
  id: "aura.administration.workflow-design", registryId: "AGOF-009", area: "administration", version: 1,
  label: "Design a workflow",
  description: "Describe states, roles, form fields and transitions; get the problems to fix and a form and transition table. Confirming saves a draft policy for the principal.",
  roles: ["admin"], generation: "deterministic",
  input: workflowInput,
  fields: [
    { name: "name", label: "Workflow name", type: "text", required: true, max: 120, placeholder: "Lab equipment request" },
    { name: "states", label: "States, one per line", type: "textarea", required: true, max: 1500, hint: "Start with the first state, for example Submitted.", example: "Submitted\nApproved" },
    { name: "roles", label: "Roles who act", type: "text", required: true, max: 300, placeholder: "Student, Office, Head of department", example: "Student, Office" },
    { name: "transitions", label: "Transitions, one per line", type: "textarea", required: true, max: 3000, hint: "From -> To : role, role", example: "Submitted -> Approved : Office" },
    { name: "fields", label: "Form fields, one per line (optional)", type: "textarea", max: 2000,
      hint: `Name : type : required or optional. Types: ${FIELD_TYPES.join(", ")}.` },
    { name: "audience", label: "Who the policy is for", type: "select",
      options: [{ value: "staff", label: "Staff" }, { value: "students", label: "Students" }, { value: "everyone", label: "Everyone" }] },
  ],
  tools: [versionsTool], maxToolCalls: 1,
  async prepare({ call, query }, input) {
    const design = designWorkflow(input);
    const existing = sameTitle(await call(versionsTool), design.title);
    const notes: PreviewItem[] = design.notes.map(note => ({ title: "Note", detail: note, tone: "info" as const }));
    if (existing) notes.push({ title: "A policy with this title exists", href: `/policies?${query}`, tone: "info",
      detail: `Saving adds a new draft version to “${existing.title}” (latest version ${existing.version}, ${existing.state === "draft" ? "awaiting a decision" : existing.state}).` });
    return {
      summary: design.problems.length ? `${plural(design.problems.length, "problem")} to fix before this workflow can be saved.`
        : `The workflow is complete: ${plural(design.states.length, "state")}, ${plural(design.valid.length, "transition")} and ${plural(design.fields.length, "form field")}. Confirming saves a draft policy; approval stays with the principal.`,
      sections: [
        { heading: "Problems to fix before saving", empty: "No problems found.", items: design.problems.slice(0, 40).map(problem => ({ title: "Fix", detail: problem, tone: "attention" as const })) },
        { heading: "States", items: design.states.map(state => ({ title: state,
          detail: state === design.start ? "First state" : design.finals.includes(state) ? "Final state" : clip(`Leads to ${design.valid.filter(t => t.from === state).map(t => t.to).join(", ")}`, 590) })) },
        { heading: "Transition table", empty: "No valid transition.", items: design.valid.map(t => ({ title: `${t.from} → ${t.to}`, detail: clip(`Who may move it: ${t.roles.join(", ") || "nobody yet"}`, 590) })) },
        { heading: "Form", empty: "No form fields.", items: design.fields.map(f => ({ title: f.label, detail: `${f.type} · ${f.required ? "required" : "optional"}` })) },
        ...(notes.length ? [{ heading: "Notes", items: notes }] : []),
      ],
      draft: { title: design.title, body: design.body },
      sources: ["Workflow described by the office", "Policy versions"],
      assumptions: ["The first state listed is where every request starts; a state with no way out is a final state.",
        "Saving creates a draft only. The principal approves or rejects it, and nothing changes until then."],
    };
  },
  write: {
    action: "draft_workflow_policy", label: "Save as draft policy", domainService: "draftPolicy", resultHref: () => "/policies",
    effect: "Saves this workflow as a draft policy version; the principal decides whether to approve it, and nothing changes until then.",
    async run(scope, input) {
      const design = designWorkflow(input);
      if (design.problems.length) throw new WorkflowError("Fix the problems listed before saving this workflow.");
      const existing = sameTitle(await policyVersions(scope), design.title);
      const saved = await draftPolicy(scope, existing ? { policy: existing.policy_id, body: design.body }
        : { kind: "service", title: design.title, audience: input.audience, body: design.body });
      return { kind: "policy_draft", ref: saved.policy };
    },
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGOF-010 Library assistant: holdings, availability, overdue book loans and the circulation steps. Read-only.

const holdingsTool: AgentTool<Awaited<ReturnType<typeof holdings>>> = {
  name: "read_library_holdings", domainService: "holdings", permission: "Any current member",
  run: ({ scope }, args) => holdings(scope, typeof args === "string" ? args : ""),
};
const loansTool: AgentTool<Awaited<ReturnType<typeof loans>>> = {
  name: "read_loans", domainService: "loans", permission: "Own loans; the office sees all",
  run: ({ scope }) => loans(scope),
};

export const libraryAssistant = defineAgent({
  id: "aura.administration.library-assistant", registryId: "AGOF-010", area: "administration", version: 1,
  label: "Library assistant",
  description: "Find books in the library, see whether a copy is on the shelf, check overdue loans and the steps for borrowing and returning.",
  roles: ["admin", "principal", "hod", "faculty", "student"], generation: "deterministic",
  input: z.object({ search: optionalText(120) }).strict(),
  fields: [{ name: "search", label: "Title or author (optional)", type: "text", max: 120, placeholder: "Signals and systems" }],
  tools: [holdingsTool, loansTool], maxToolCalls: 2,
  async prepare({ call, scope, query }, input) {
    const [found, loaned] = await Promise.all([call(holdingsTool, input.search ?? ""), call(loansTool)]);
    const office = scope.role === "admin";
    const q = input.search ? encodeURIComponent(input.search) : "";
    const link = `/facilities?${query}${q && q.length <= 200 ? `&q=${q}` : ""}`;
    const shelf = [...found].sort((a, b) => Number(b.available > 0) - Number(a.available > 0) || a.title.localeCompare(b.title));
    const books = loaned.filter(loan => loan.kind === "book" && !loan.returned_at);
    const overdue = books.filter(loan => loan.overdue);
    const onShelf = found.filter(row => row.available > 0).length;
    const steps: PreviewItem[] = office ? [
      { title: "1. Find the copy", detail: "Search the holding and check that a copy is on the shelf." },
      { title: "2. Issue it", detail: "At the library desk, issue it to a current member with a due date that is not in the past." },
      { title: "3. Receive it back", detail: "When it is returned, record its condition as good, damaged or lost." },
      { title: "Overdue copies", detail: "Follow up with the borrower. This assistant does not issue, return or charge for anything.", href: link },
    ] : [
      { title: "1. Find the book", detail: "Search here and check that a copy is on the shelf." },
      { title: "2. Borrow it", detail: "Ask at the library desk; the office issues it to you with a due date." },
      { title: "3. Return it", detail: "Bring it back to the desk by the due date; the office records its condition." },
    ];
    return {
      summary: `${plural(found.length, "holding")}${input.search ? ` match “${clip(input.search, 60)}”` : " in the library"}, ${onShelf} with a copy on the shelf; `
        + `${plural(overdue.length, "overdue book loan")}${office ? "" : " of yours"}.`,
      sections: [
        { heading: input.search ? "Matching holdings" : "Library holdings", empty: "No holding matches this search.",
          items: shelf.slice(0, 40).map(row => ({ title: clip(row.title, 200), href: link, tone: row.available > 0 ? "ok" as const : "attention" as const,
            detail: `${row.author} · ${row.available > 0 ? `${row.available} of ${plural(row.copies, "copy", "copies")} on the shelf` : `all ${plural(row.copies, "copy", "copies")} on loan`}` })) },
        { heading: office ? "Overdue book loans" : "Your book loans", empty: office ? "No book loan is overdue." : "You have no book on loan.",
          items: (office ? overdue : books).slice(0, 40).map(loan => ({ title: clip(loan.item, 200), tone: loan.overdue ? "attention" as const : "info" as const,
            detail: `${office ? `${loan.borrower} · ` : ""}${loan.overdue ? "was due" : "due"} ${formatDate(loan.due_on)}` })) },
        { heading: "How borrowing works", items: steps },
      ],
      sources: ["Library holdings", office ? "Library loans" : "Your library loans"],
      assumptions: ["Copies on the shelf are the copies held minus those currently on loan."],
    };
  },
});

export const administrationServicesAgents: CatalogAgent[] = [procurementComparison, examinationPlanning, policyKnowledge, workflowDesign, libraryAssistant];
