import { waitingKind } from "./waiting";

/** Where a notification opens: the thing it is about, not the list it stands in. Shared with the delivery history (SL-011). */
export const notificationLink = (item: { kind: string; entity_id: string; place?: string | null }, query: string) =>
  waitingKind(item.kind)?.href(query, item.entity_id, item.place ?? null)
  ?? (["assignment", "reminder", "result"].includes(item.kind) ? `/assignments/${item.entity_id}?${query}`
  : item.kind === "class" || item.kind === "attendance" || item.kind === "cover" ? `/timetable?${query}&session=${item.entity_id}#class-details`
  : item.kind === "notice" ? `/notices?${query}&notice=${item.entity_id}#notice-${item.entity_id}`
  : item.kind === "student_record" ? `/activity-points?${query}#record-${item.entity_id}`
  : item.kind === "material" ? `/materials?${query}#material-${item.entity_id}`
  : item.kind === "case" ? `/cases?${query}&item=${item.entity_id}`
  : item.kind === "correction" ? `/timetable?${query}#item-${item.entity_id}`
  : item.kind === "partnership" ? `/partnerships?${query}#item-${item.entity_id}`
  : item.kind === "meeting" ? `/meetings?${query}#item-${item.entity_id}`
  : item.kind === "escalation" ? `/overview?${query}#decisions-title`
  : item.kind === "appraisal" ? `/appraisal?${query}&open=${item.entity_id}`
  : item.kind === "record_watch" ? `/audit/opened/${item.entity_id}?${query}`
  : item.kind === "mail_limit" ? `/admin/channels?${query}`
  : item.kind === "account" ? `/settings?${query}#password-title`
  : item.kind === "feedback" ? `/feedback?${query}#round-${item.entity_id}`
  : item.kind === "fee" ? `/finance?${query}`
  : item.kind === "library_hold" ? `/facilities?${query}#item-${item.entity_id}`
  : item.kind === "loan_due" ? `/facilities?${query}#item-${item.entity_id}`
  : item.kind === "bus" || item.kind === "bus_eta" ? `/transport?${query}#bus-alerts`
  : item.kind === "exam_seat" ? !item.place ? `/exams?${query}` : query.includes("role=student") ? `/exams?${query}#exam-${item.place}` : `/exams/seating/${item.entity_id}/rooms/${item.place}?${query}`
  : item.kind === "sport" ? `/sports?${query}#item-${item.entity_id}`
  : item.kind === "attendance_shortage" ? `/academics?${query}#subject-${item.entity_id}`
  : item.kind === "attendance_digest" ? `/mentoring?${query}#mentee-attendance` : `/requests?${query}&view=all&item=${item.entity_id}`);
