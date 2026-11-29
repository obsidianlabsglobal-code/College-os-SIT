// Plain-language labels for internal keys (audit actions, automation events), so pages never show raw keys.
const areas: Record<string, string> = {
  aura: "AURA", service_request: "Service request", roster_import: "Roster import", student_record: "Student record",
  attendance_correction: "Attendance correction", course_resource: "Course material", course_plan: "Course plan",
  study_group: "Study group", support_service: "Support service", sport: "Sports", class: "Class", grade: "Grade",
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
  "case", "certificate", "class", "club", "consent", "course_plan", "course_resource", "delegation", "development", "exam", "export", "institution", "grade", "improvement",
  "learning", "library", "loan", "meeting", "mentoring", "outcome", "policy", "preferences", "profile", "question", "quiz", "research",
  "roster_import", "search", "service_request", "signup", "sport", "student_record", "study_group", "submission", "support_service", "team", "transport"]
  .map(value => ({ value: `${value}.`, label: actionLabel(value) })).sort((a, b) => a.label.localeCompare(b.label));
