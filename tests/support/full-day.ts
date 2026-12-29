import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail } from "../../scripts/fixtures";

// A full day in a college of its own, for the pictures, the colour check and the check with large text: a long college name, six classes with free time and a
// long lab between them, long subject and teacher names, a class of 62, attendance, an exam, fees and notices. All made up, and no other test's college
// changes. A class is going on now, except in the first hours of the night and the evening, when the day would run over midnight.
export const longCollege = "Shri Fictional Memorial Institute of Technology and Management Studies";
const subjects: [name: string, from: number, minutes: number, missed: number][] = [
  ["Mathematics for Electrical Engineering Stream 1", 0, 55, 1], ["Constitution of India, Professional Ethics and Human Rights", 60, 55, 5], ["Physics for Electrical Engineering", 135, 55, 2],
  ["Elements of Mechanical Engineering", 195, 55, 0], ["Programming Fundamentals and Computational Thinking Laboratory", 295, 110, 3], ["Communicative English", 410, 55, 1],
];

export type FullDay = { institution: string; student: string; teacher: string; session: string };
/** Adds it and gives the college, the names to sign in with (support/core-jobs.ts signInAs) and the class of this moment. */
export async function fullDay(): Promise<FullDay> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Use a local fictional migration database.");
  const db = new Client({ connectionString: url }), tag = randomUUID().slice(0, 6), [i, department, scheme, term, section, room, office] = Array.from({ length: 7 }, () => randomUUID());
  const people = { student: `day-student-${tag}`, teacher: `day-teacher-${tag}` }, mates = Array.from({ length: 61 }, (_, n) => `day-${tag}-${n + 2}`), head = `day-head-${tag}`;
  let session = "";
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query("INSERT INTO institution (id,name) VALUES ($1,$2)", [i, longCollege]);
    await db.query("INSERT INTO department (institution_id,id,name) VALUES ($1,$2,'Electrical and Electronics Engineering')", [i, department]);
    await db.query("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,'Fictional 2025 scheme')", [i, scheme]);
    await db.query("INSERT INTO academic_term (institution_id,id,scheme_id,name,ends_on) VALUES ($1,$2,$3,'Semester 1',(now() AT TIME ZONE 'Asia/Kolkata')::date+40)", [i, term, scheme]);
    await db.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,'Section D')", [i, section]);
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Lecture hall 204, Block B','room','Fictional campus')", [i, room]);
    const names = ["Ananya Fictional Raghavendra", "Dr. Venkataramana Fictionalacharya Subramanyam", "Prof. Head Fictional", ...mates.map((_, n) => `${["Aarav", "Bhavya", "Chandrashekharaiah", "Divya", "Esha"][n % 5]} ${["Fictional", "Sample Venkatanarasimhamurthy", "Example", "Demo"][n % 4]}`)];
    const ids = [people.student, people.teacher, head, ...mates];
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT x.id,x.name,x.email,true FROM jsonb_to_recordset($1::jsonb) x(id text,name text,email text)`,
      [JSON.stringify(ids.map((id, n) => ({ id, name: names[n], email: demoEmail(id) })))]);
    // The two who sign in use the password of every made-up person.
    await db.query(`INSERT INTO account (id,"accountId","providerId","userId",password,"updatedAt") SELECT x||'-login',x,'credential',x,(SELECT a.password FROM account a JOIN "user" u ON u.id=a."userId" WHERE u.email=$2 AND a."providerId"='credential'),now()
      FROM unnest($1::text[]) x`, [[people.student, people.teacher], demoEmail("student")]);
    await db.query("INSERT INTO membership (institution_id,account_id,role,department_id) SELECT $1::uuid,x,'student',NULL::uuid FROM unnest($2::text[]) x UNION ALL SELECT $1,$3,'faculty',NULL UNION ALL SELECT $1,$4,'hod',$5", [i, [people.student, ...mates], people.teacher, head, department]);
    await db.query("INSERT INTO person_detail (institution_id,account_id,usn) SELECT $1,x,'4QX25EE'||lpad(n::text,3,'0') FROM unnest($2::text[]) WITH ORDINALITY u(x,n)", [i, [people.student, ...mates]]);
    await db.query(`INSERT INTO see_eligibility_rule (institution_id,scheme_id,revision,cie_max_marks,cie_min_percent,attendance_min_percent,condonation_floor_percent,confirmed,source,set_by) VALUES ($1,$2,1,50,40,75,65,true,'Fictional circular',$3)`, [i, scheme, head]);
    // The day begins so that its third class is on now, and never leaves today.
    const { rows: [{ start }] } = await db.query<{ start: Date }>(`SELECT (d+make_interval(mins=>greatest(5,least(960,(extract(epoch FROM t)/60)::int-150)))) AT TIME ZONE 'Asia/Kolkata' AS start
      FROM (SELECT date_trunc('day',now() AT TIME ZONE 'Asia/Kolkata') d,(now() AT TIME ZONE 'Asia/Kolkata')::time t) x`);
    for (const [name, from, minutes, missed] of subjects) {
      const course = randomUUID(), offering = randomUUID(), today = randomUUID(), at = new Date(start.getTime() + from * 60_000);
      await db.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, course, department, name]);
      await db.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offering, course, section, term]);
      await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1::uuid,$2::uuid,x,'student' FROM unnest($3::text[]) x UNION ALL SELECT $1,$2,$4,'faculty'", [i, offering, [people.student, ...mates], people.teacher]);
      const held = (id: string, day: number, state: string) => db.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,tstzrange($8::timestamptz+make_interval(days=>$9),$8::timestamptz+make_interval(days=>$9,mins=>$10),'[)'),$11,1,$6,now())`, [i, id, today, offering, section, people.teacher, room, at, day, minutes, state]);
      await held(today, 0, "published");
      if (at <= new Date() || !session) session = today;
      for (const day of [1, 2, 3]) await held(randomUUID(), day, "published");
      for (let day = 1; day <= 10; day++) {
        const id = randomUUID();
        await held(id, -day, "conducted");
        await db.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, id, people.teacher]);
        await db.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) SELECT $1,$2,1,x,CASE WHEN x=$4 AND $5 THEN 'absent' ELSE 'present' END FROM unnest($3::text[]) x", [i, id, [people.student, ...mates], people.student, day <= missed]);
      }
      if (from === 135) await db.query(`INSERT INTO exam_sitting (institution_id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
        SELECT $1,$2,$3,'internal','Second internal assessment test',tstzrange(x.at,x.at+interval '90 minutes','[)'),$4,$5,'published',$5,now() FROM (SELECT (date_trunc('day',now() AT TIME ZONE 'Asia/Kolkata')+interval '9 days 5 hours') AT TIME ZONE 'Asia/Kolkata' AS at) x`, [i, offering, section, room, head]);
    }
    await db.query(`INSERT INTO fee_record (institution_id,student_id,code,label,amount_paise,due_on,state,recorded_by,decided_by,decided_at,decision_reason) SELECT $1,$2,code,label,rupees*100,(now() AT TIME ZONE 'Asia/Kolkata')::date+days,'approved',$3,$4,now(),'Fictional approval'
      FROM (VALUES ('TUITION-1','College fees, semester 1',38000,18),('BUS-1','College bus, whole year',8000,25)) x(code,label,rupees,days)`, [i, people.student, head, people.teacher]);
    await db.query("INSERT INTO fee_import (institution_id,id,file_name,line_count,imported_by) VALUES ($1,$2,'fictional.csv',1,$3)", [i, office, head]);
    await db.query(`INSERT INTO fee_import_line (institution_id,import_id,line,transaction_ref,usn,fee_code,amount_paise,paid_on,result,student_id,fee_record_id)
      SELECT $1,$2,2,'FICT-PAY-1','4QX25EE001','TUITION-1',2000000,(now() AT TIME ZONE 'Asia/Kolkata')::date-20,'matched',$3,id FROM fee_record WHERE institution_id=$1 AND code='TUITION-1'`, [i, office, people.student]);
    for (const [title, body, hours] of [["Library open till 8 PM this week", "The library stays open till 8 PM from Monday to Saturday, so that you can prepare for the second internal assessment. Bring your college card.", 3],
      ["Second internal assessment: seating and timings", "Reach your hall 15 minutes early. Your seat number is on the exam page. Phones stay in your bag, switched off.", 30], ["Sports day moved to 14 January", "Heavy rain is expected, so sports day is now on 14 January. Teams keep their practice times.", 80]] as const)
      await db.query("INSERT INTO notice (institution_id,author_id,author_role,title,body,published_at) VALUES ($1,$2,'principal',$3,$4,now()-make_interval(hours=>$5))", [i, head, title, body, hours]);
    // Not their first sign-in: the short tour would stand in front of the page.
    await db.query("INSERT INTO guide_walkthrough (institution_id,account_id,role,outcome) VALUES ($1,$2,'student','finished'),($1,$3,'faculty','finished')", [i, people.student, people.teacher]);
    await db.query("COMMIT");
  } catch (error) { await db.query("ROLLBACK"); throw error; } finally { await db.end(); }
  return { institution: i, ...people, session };
}
