import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { fixtures as f } from "../scripts/fixtures";

const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
/** College wall time `days` from now, as a form sends it. */
export const at = (days: number, hour: number) => `${day(days)}T${String(hour).padStart(2, "0")}:00`;

/** Fictional rooms, teachers, two courses in two sections, and students, kept apart from the shared demo classes. */
export async function seatingFixture(owner: Pool, size = 10) {
  const tag = randomUUID().slice(0, 6), i = f.institution;
  const person = async (role: string, name: string) => {
    const id = randomUUID();
    await owner.query('INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,true)', [id, name, `${id}@nexus.example.invalid`]);
    await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,$3)", [i, id, role]);
    return id;
  };
  const rooms: string[] = [], teachers: string[] = [], courses: string[] = [], sections: string[] = [], offerings: string[] = [], students: string[][] = [];
  for (const [n, capacity] of [30, 24, 12, 40].entries()) {
    rooms.push(randomUUID());
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional exam block',$4)", [i, rooms[n], `Seating hall ${tag} ${n + 1}`, capacity]);
  }
  for (const n of [1, 2, 3, 4]) teachers.push(await person("faculty", `Fictional teacher ${tag} ${n}`));
  for (const n of [0, 1]) {
    courses.push(randomUUID()); sections.push(randomUUID()); offerings.push(randomUUID());
    await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, courses[n], f.department, `Fictional course ${tag} ${n + 1}`]);
    await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, sections[n], `Fictional section ${tag} ${n + 1}`]);
    await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offerings[n], courses[n], sections[n], f.term]);
    students.push([]);
    for (let s = 1; s <= size; s++) {
      const id = await person("student", `Fictional student ${tag} ${n + 1}-${String(s).padStart(2, "0")}`);
      students[n].push(id);
      await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, offerings[n], id]);
    }
  }
  return { tag, rooms, teachers, courses, sections, offerings, students, person };
}
export type SeatingFixture = Awaited<ReturnType<typeof seatingFixture>>;

/** Removes seating plans in these rooms or exams, then the fixture. People and history rows stay, without membership. */
export async function clearSeatingFixture(owner: Pool, x: SeatingFixture) {
  const i = f.institution;
  const plans = (await owner.query<{ id: string }>(`SELECT DISTINCT s.plan_id AS id FROM exam_seating_sitting s JOIN exam_sitting e ON (e.institution_id,e.id)=(s.institution_id,s.sitting_id)
    WHERE e.institution_id=$1 AND e.offering_id=ANY($2) UNION SELECT plan_id FROM exam_seating_room WHERE institution_id=$1 AND room_id=ANY($3)`, [i, x.offerings, x.rooms])).rows.map(r => r.id);
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND kind='exam_seat' AND entity_id=ANY($2)", [i, plans]);
  for (const table of ["exam_room_record", "exam_seat", "exam_seating_invigilator", "exam_seating_room", "exam_seating_sitting"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND plan_id=ANY($2)`, [i, plans]);
  await owner.query("DELETE FROM exam_seating_plan WHERE institution_id=$1 AND id=ANY($2)", [i, plans]);
  await owner.query("DELETE FROM exam_easy_seat WHERE institution_id=$1 AND student_id=ANY($2)", [i, x.students.flat()]);
  await owner.query("DELETE FROM exam_registration WHERE institution_id=$1 AND sitting_id IN (SELECT id FROM exam_sitting WHERE institution_id=$1 AND offering_id=ANY($2))", [i, x.offerings]);
  await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND (offering_id=ANY($2) OR room_id=ANY($3))", [i, x.offerings, x.rooms]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND (offering_id=ANY($2) OR room_id=ANY($3))", [i, x.offerings, x.rooms]);
  await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=ANY($2)", [i, x.rooms]);
  await owner.query("DELETE FROM staff_leave WHERE institution_id=$1 AND account_id=ANY($2)", [i, x.teachers]);
  await owner.query("DELETE FROM delegation WHERE institution_id=$1 AND delegate_id=ANY($2)", [i, x.teachers]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=ANY($2)", [i, x.offerings]);
  await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=ANY($2)", [i, x.offerings]);
  await owner.query("DELETE FROM course WHERE institution_id=$1 AND id=ANY($2)", [i, x.courses]);
  await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=ANY($2)", [i, x.sections]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [i, [...x.students.flat(), ...x.teachers]]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, x.rooms]);
}
