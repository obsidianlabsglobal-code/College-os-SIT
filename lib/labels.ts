// Plain-language labels for internal keys (audit actions, automation events), so pages never show raw keys.
const areas: Record<string, string> = {
  aura: "AURA", service_request: "Service request", roster_import: "Roster import", student_record: "Student record",
  attendance_correction: "Attendance correction", course_resource: "Course material", course_plan: "Course plan",
  study_group: "Study group", support_service: "Support service", sport: "Sports", class: "Class", grade: "Grade",
  equipment_request: "Equipment request", service_desk: "Service desk", room: "Room",
};
const sentence = (text: string) => { const t = text.replace(/[._]+/g, " ").trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

/** "transport.trip_started" → "Transport · Trip started". */
export function actionLabel(key: string) {
  const [area, ...rest] = key.split(".");
  const name = areas[area] ?? sentence(area);
  return rest.length ? `${name} · ${sentence(rest.join(" "))}` : name;
}

/** Areas for the audit filter: value is the stored key prefix, label is what people read. */
export const auditAreas = ["account", "allocation", "application", "assignment", "attendance", "attendance_correction", "aura", "booking", "calendar",
  "case", "certificate", "class", "club", "college", "consent", "course_feedback", "course_plan", "course_resource", "delegation", "development", "equipment", "equipment_request", "exam", "export", "institution", "grade", "improvement",
  "learning", "library", "loan", "meeting", "mentoring", "outcome", "policy", "preferences", "profile", "question", "quiz", "research",
  "room", "roster_import", "search", "service_desk", "service_request", "signup", "sport", "student_record", "study_group", "submission", "support_service", "team", "transport"]
  .map(value => ({ value: `${value}.`, label: actionLabel(value) })).sort((a, b) => a.label.localeCompare(b.label));

/** Where a request to the office, a letter or a case stands, in the words every page, the home and the ask box use. The database closes a request that was
 * taken back as "declined" with a time beside it, so the flag is always asked for: nobody declined it. */
const standing = { submitted: "Submitted", open: "Open", in_progress: "In progress", resolved: "Resolved", declined: "Declined" } as const;
export type Standing = keyof typeof standing;
export const TAKEN_BACK = "Taken back";
export const standingWords = (state: string, takenBack: boolean) => takenBack ? TAKEN_BACK : standing[state as Standing] ?? sentence(state);
