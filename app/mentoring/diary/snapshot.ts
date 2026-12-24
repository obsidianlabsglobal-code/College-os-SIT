import { attendancePercentage } from "../../../lib/attendance-math";
import type { ProctorMeeting } from "../../../lib/proctor-diary";

const percent = (present: number, recorded: number) => recorded ? `${attendancePercentage(present, recorded)}%` : "not yet recorded";
/** The attendance and marks snapshot saved with a meeting, in plain words. */
export const snapshotText = (m: ProctorMeeting) => [`Attendance ${percent(m.attendance_present, m.attendance_recorded)}`
  + (m.attendance_below ? `, ${m.attendance_below} ${m.attendance_below === 1 ? "subject" : "subjects"} below target` : ""),
m.marks_courses ? `Internal marks low in ${m.marks_low} of ${m.marks_courses} ${m.marks_courses === 1 ? "course" : "courses"}` : "No published internal marks"];
