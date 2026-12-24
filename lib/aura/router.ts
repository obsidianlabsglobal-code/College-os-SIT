import type { CapabilityName } from "./capabilities";
import { attendanceQuestion } from "./attendance-question";

// Deterministic intent matching. A short request that names exactly one supported read is answered from the
// database with zero model calls. Anything longer, ambiguous or action-oriented is not guessed at here.

const patterns: { capability: CapabilityName; pattern: RegExp }[] = [
  { capability:"get_next_class",pattern:/^(?:(?:when|where) is (?:my |the )?|(?:when|where)'s (?:my |the )?|my )?next class[?.!]?$/ },
  { capability:"list_pending_assignments",pattern:/^(?:what work is pending|(?:my )?pending work|what work is due)[?.!]?$/ },
  { capability: "list_my_timetable", pattern: /\btimetable\b/ },
  { capability: "list_my_attendance", pattern: /\battendance\b/ },
  { capability: "list_published_feedback", pattern: /\b(feedback|results?|marks|grades?|scores?)\b/ },
  { capability: "list_pending_evaluations", pattern: /\b(pending (evaluations?|grading|submissions?)|evaluation queue|grading queue|to (grade|evaluate))\b/ },
  { capability: "list_my_assignments", pattern: /\b(assignments?|homework|due work|deadlines?)\b/ },
  { capability: "list_notices", pattern: /\b(notices?|announcements?|circulars?)\b/ },
  { capability: "list_my_requests", pattern: /\b(service requests?|my requests?|tickets?)\b/ },
  { capability: "list_clubs", pattern: /\b(clubs?|communities)\b/ },
];

const action = /\b(plan|organi[sz]e|create|book|reserve|schedule|write|draft|explain|why|how|help|compare|summari[sz]e|publish|delete|change|update|submit|cancel|approve)\b/;
const event = /\b(event|workshop|meetup|session|hackathon|seminar|talk)\b/;

// AI-016: requests to make a grade, credential, money or permission decision are L4 (people only). They are refused
// here, before any tool or model sees them, whatever the caller's role.
const decide = /\b(change|update|edit|set|raise|increase|lower|publish|approve|award|issue|revoke|waive|refund|pay|charge|grant|remove|assign|promote|make)\b/;
// A question about how something works ("how do I pay fees?") asks for information, not a decision, so it is answered.
const question = /^(?:how|where|when|what|why|who|which)\b/;
const sensitive = /\b(grades?|marks|results?|scores?|cgpa|gpa|certificates?|credentials?|degrees?|transcripts?|fees?|fines?|payments?|refunds?|money|scholarships?|roles?|permissions?|access|admin)\b/;

// AI-012: a short request for the day's overview runs the caller's declared multi-step plan.
const briefing = /^(?:brief me|my day|plan my day|my briefing|daily briefing|what(?:'s| is) on today|today)[?.!]?$/;

export type Route =
  | { kind: "refused"; level: 4 }
  | { kind: "plan" }
  | { kind: "direct"; capability: CapabilityName }
  | { kind: "event" }
  | { kind: "interpret" };

/** `attendance`: whether an attendance question whose wording alone doesn't settle it names one of the asker's own subjects (isAttendanceQuestion). */
export function routeMessage(message: string, allowed: readonly string[], attendance = false): Route {
  const text = message.toLowerCase().replace(/\s+/g, " ").trim();
  const words = text.split(" ").length;
  if (!question.test(text) && decide.test(text) && sensitive.test(text)) return { kind: "refused", level: 4 };
  if (briefing.test(text)) return { kind: "plan" };
  if (allowed.includes("check_attendance_plan") && (attendance || attendanceQuestion(message)?.sure)) return { kind: "direct", capability: "check_attendance_plan" };
  if (action.test(text) && event.test(text)) return { kind: "event" };
  if (words > 12 || action.test(text)) return { kind: "interpret" };
  const matches = patterns.filter(entry => allowed.includes(entry.capability) && entry.pattern.test(text));
  // "pending grading" also contains "grading"; prefer the most specific single match for the caller's role.
  if (matches.length === 1) return { kind: "direct", capability: matches[0].capability };
  if (matches.length === 2 && matches.some(match => match.capability === "list_pending_evaluations")) {
    return { kind: "direct", capability: "list_pending_evaluations" };
  }
  return { kind: "interpret" };
}
