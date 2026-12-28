// covers: DH-021
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { departmentReviews, reviewSportActivity, sportOversight, studentsAwayForSport } from "../lib/sport-oversight";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const sport = `Hockey ${tag}`;
const ids: Record<string, string> = { ground: randomUUID(), court: randomUUID(), session: randomUUID(), exam: randomUUID(), laterExam: randomUUID(), mech: `fictional-mech-${tag}`, tournament: randomUUID(),
  past: randomUUID(), match: randomUUID(), other: randomUUID(), training: randomUUID(), travel: randomUUID() };
const team: Record<"ece" | "open" | "mech" | "mechOpen" | "rival", string> = { ece: randomUUID(), open: randomUUID(), mech: randomUUID(), mechOpen: randomUUID(), rival: randomUUID() };
const isoDay = (days: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const day = isoDay(20), next = isoDay(21);
const at = (date: string, time: string) => `${date}T${time}:00+05:30`;
const range = (date: string, from: string, to: string, end = date) => `[${at(date, from)},${at(end, to)})`;

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const admin = as.get("admin")!.account, coach = as.get("faculty")!.account;
  const asha = as.get("student")!.account, neel = as.get("outsider")!.account;
  // A fictional student who takes only a Mechanical Engineering course: never a student of the HOD's department.
  await owner.query('INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,true)', [ids.mech, `Mech Student ${tag}`, `${ids.mech}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [i, ids.mech]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, fixtures.otherDepartmentOffering, ids.mech]);
  for (const [id, name] of [[ids.ground, `Turf ${tag}`], [ids.court, `Hall ${tag}`]])
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [i, id, name]);
  await owner.query(`INSERT INTO sport_tournament (institution_id,id,name,sport,level,starts_on,ends_on,created_by) VALUES ($1,$2,$3,$4,'intercollege',$5,$6,$7)`,
    [i, ids.tournament, `Open cup ${tag}`, sport, isoDay(-30), isoDay(60), admin]);
  for (const [id, name, department, external] of [[team.ece, `ECE ${tag}`, fixtures.department, false], [team.open, `College XI ${tag}`, null, false],
    [team.mech, `Mech ${tag}`, fixtures.otherDepartment, false], [team.mechOpen, `Mech friends ${tag}`, null, false], [team.rival, `Rival ${tag}`, null, true]] as const)
    await owner.query(`INSERT INTO sport_team (institution_id,id,sport,name,department_id,external,coach_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [i, id, sport, name, department, external, external ? null : coach, admin]);
  for (const [teamId, student] of [[team.ece, asha], [team.open, neel], [team.open, ids.mech], [team.mech, ids.mech], [team.mechOpen, ids.mech]])
    await owner.query(`INSERT INTO team_player (institution_id,team_id,student_id,state,reason,decided_by,decided_at) VALUES ($1,$2,$3,'selected','Fictional',$4,now())`,
      [i, teamId, student, coach]);
  for (const teamId of Object.values(team)) await owner.query("INSERT INTO tournament_entry (institution_id,tournament_id,team_id) VALUES ($1,$2,$3)", [i, ids.tournament, teamId]);
  const fixture = (id: string, home: string, away: string, venue: string, slot: string) => owner.query(`INSERT INTO sport_fixture
    (institution_id,id,tournament_id,home_team_id,away_team_id,venue_id,official_id,slot,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::tstzrange,$9)`,
  [i, id, ids.tournament, home, away, venue, admin, slot, admin]);
  await fixture(ids.match, team.ece, team.open, ids.ground, range(day, "10:00", "12:00"));
  await fixture(ids.other, team.mech, team.mechOpen, ids.court, range(day, "10:00", "12:00"));
  await fixture(ids.past, team.ece, team.rival, ids.ground, range(isoDay(-5), "10:00", "12:00"));
  await owner.query(`INSERT INTO team_training (institution_id,id,team_id,venue_id,slot,created_by) VALUES ($1,$2,$3,$4,$5::tstzrange,$6)`,
    [i, ids.training, team.ece, ids.court, range(next, "09:00", "10:00"), coach]);
  // A published class during the match and a published exam during the training, both for Asha's offering.
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,$6::tstzrange,'published',$4,now() FROM offering o WHERE o.institution_id=$1 AND o.id=$3`,
  [i, ids.session, fixtures.offering, coach, ids.court, range(day, "11:00", "12:00")]);
  await owner.query(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
    SELECT $1,$2,$3,o.section_id,'internal',$4,$5::tstzrange,$6,$7,'published',$8,now() FROM offering o WHERE o.institution_id=$1 AND o.id=$3`,
  [i, ids.exam, fixtures.offering, `Internal test ${tag}`, range(next, "09:30", "11:00"), ids.ground, coach, admin]);
  // Another exam of the same class, away from the training: it is no clash (it was shown as one).
  await owner.query(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
    SELECT $1,$2,$3,o.section_id,'internal',$4,$5::tstzrange,$6,$7,'published',$8,now() FROM offering o WHERE o.institution_id=$1 AND o.id=$3`,
  [i, ids.laterExam, fixtures.offering, `Later test ${tag}`, range(next, "14:00", "15:00"), ids.ground, coach, admin]);
  // Approved travel for the open team, from the morning of the match day to the next evening.
  await owner.query(`INSERT INTO sport_travel (institution_id,id,team_id,tournament_id,destination,purpose,journey,requested_by,state,decided_by,reason)
    VALUES ($1,$2,$3,$4,'Fictional City','Away leg',$5::tstzrange,$6,'approved',$7,'Fictional approval')`,
  [i, ids.travel, team.open, ids.tournament, range(day, "06:00", "20:00", next), coach, admin]);
  for (const student of [neel, ids.mech]) await owner.query("INSERT INTO sport_traveller (institution_id,travel_id,student_id) VALUES ($1,$2,$3)", [i, ids.travel, student]);
});

after(async () => {
  const teamIds = Object.values(team);
  await owner.query("DELETE FROM sport_department_review WHERE institution_id=$1 AND (fixture_id IN ($2,$3,$4) OR training_id=$5)", [i, ids.match, ids.other, ids.past, ids.training]);
  await owner.query("DELETE FROM sport_traveller WHERE institution_id=$1 AND travel_id=$2", [i, ids.travel]);
  await owner.query("DELETE FROM sport_travel WHERE institution_id=$1 AND id=$2", [i, ids.travel]);
  await owner.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND id IN ($2,$3,$4)", [i, ids.match, ids.other, ids.past]);
  await owner.query("DELETE FROM team_training WHERE institution_id=$1 AND id=$2", [i, ids.training]);
  for (const table of ["team_player", "tournament_entry"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND team_id=ANY($2)`, [i, teamIds]);
  await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id=ANY($2)", [i, teamIds]);
  await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=$2", [i, ids.tournament]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, ids.session]);
  await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND id IN ($2,$3)", [i, ids.exam, ids.laterExam]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id IN ($2,$3)", [i, ids.ground, ids.court]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=$2", [i, ids.mech]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2", [i, ids.mech]);
  await owner.query('DELETE FROM "user" WHERE id=$1', [ids.mech]);
  await Promise.all([db.end(), owner.end()]);
});

test("the HOD sees in-scope teams with their department's players and the upcoming fixtures and training with clashes", async () => {
  const hod = as.get("hod")!;
  const { teams, activities } = await sportOversight(hod);
  const mine = teams.filter(t => Object.values(team).includes(t.id));
  assert.deepEqual(mine.map(t => t.id).sort(), [team.ece, team.open].sort(), "own department team and the open team with a department student");
  assert.deepEqual(mine.find(t => t.id === team.ece)?.members, ["Asha Sen"]);
  assert.deepEqual(mine.find(t => t.id === team.open)?.members, ["Neel Das"], "players from other departments are not listed");
  const ours = activities.filter(a => [ids.match, ids.other, ids.past, ids.training].includes(a.id));
  assert.deepEqual(ours.map(a => a.id), [ids.match, ids.training], "the other department's fixture and past fixtures are left out");
  const [match, training] = ours;
  assert.deepEqual(match.clashes.map(c => [c.student, c.kind]), [["Asha Sen", "class"]]);
  assert.deepEqual(training.clashes.map(c => [c.student, c.kind, c.title]), [["Asha Sen", "exam", `Internal test ${tag}`]]);
  assert.equal(match.review, null);
  for (const alias of ["faculty", "admin", "principal", "student"]) {
    const view = await sportOversight(as.get(alias)!);
    assert.deepEqual([view.teams, view.activities], [[], []], alias);
  }
  const tenant = await sportOversight({ ...as.get("tenant")!, role: "hod" });
  assert.ok(!tenant.teams.some(t => Object.values(team).includes(t.id)), "another institution sees nothing");
});

test("the HOD marks a fixture reviewed or flags a concern with a reason, only within scope; coaches and the office see it", async () => {
  const hod = as.get("hod")!, coach = as.get("faculty")!, admin = as.get("admin")!;
  const review = { kind: "fixture", id: ids.match, department: fixtures.department, decision: "reviewed" } as const;
  await assert.rejects(reviewSportActivity(hod, { ...review, decision: "concern" }), /reason for the concern/);
  for (const who of [coach, admin, as.get("principal")!, as.get("student")!, { ...as.get("tenant")!, role: "hod" as const }])
    await assert.rejects(reviewSportActivity(who, review), /unavailable|out of date|can do this/);
  await assert.rejects(reviewSportActivity(hod, { ...review, department: fixtures.otherDepartment }), /unavailable|out of date|can do this/, "a department the HOD does not hold");
  await assert.rejects(reviewSportActivity(hod, { ...review, id: ids.other }), /unavailable|out of date|can do this/, "the other department's fixture");
  await assert.rejects(reviewSportActivity(hod, { ...review, id: ids.past }), /unavailable|out of date|can do this/, "a fixture that has already happened");
  await assert.rejects(reviewSportActivity(hod, { ...review, kind: "training", id: ids.match }), /unavailable|out of date|can do this/);

  await reviewSportActivity(hod, review);
  await reviewSportActivity(hod, { kind: "training", id: ids.training, department: fixtures.department, decision: "concern", reason: "Asha has an internal test at 9:30." });
  const ours = (await sportOversight(hod)).activities.filter(a => a.id === ids.match || a.id === ids.training);
  assert.deepEqual(ours.map(a => [a.review?.decision, a.review?.reason]), [["reviewed", null], ["concern", "Asha has an internal test at 9:30."]]);
  assert.equal((await owner.query("SELECT state FROM sport_fixture WHERE id=$1", [ids.match])).rows[0].state, "scheduled", "a review never changes the fixture");

  for (const who of [admin, coach]) {
    const seen = await departmentReviews(who, [ids.match, ids.training]);
    assert.equal(seen.get(ids.match)?.[0].decision, "reviewed", who.role);
    assert.equal(seen.get(ids.training)?.[0].department, "Electronics and Communication Engineering");
  }
  for (const who of [as.get("student")!, as.get("replacement")!]) assert.equal((await departmentReviews(who, [ids.match, ids.training])).size, 0, who.role);

  const actions = (await owner.query("SELECT action FROM audit_event WHERE actor_id=$1 AND entity_id IN ($2,$3) ORDER BY occurred_at", [hod.account, ids.match, ids.training]))
    .rows.map(r => r.action);
  assert.deepEqual(actions, ["sport.fixture_reviewed", "sport.training_concern_flagged"]);
});

test("the HOD lists their department's students away for sports on a chosen day, with the classes they would miss", async () => {
  const hod = as.get("hod")!;
  const away = (await studentsAwayForSport(hod, day)).filter(row => row.team.endsWith(tag));
  assert.deepEqual(away.map(row => [row.student, row.activity, row.team]).sort(),
    [["Asha Sen", "match", `ECE ${tag}`], ["Neel Das", "match", `College XI ${tag}`], ["Neel Das", "travel", `College XI ${tag}`]].sort());
  assert.ok(!away.some(row => row.student.startsWith("Mech Student")), "students of other departments are not listed");
  assert.deepEqual(away.find(row => row.student === "Asha Sen")?.classes.map(c => c.title), ["Introduction to Programming · Section A"]);
  const following = (await studentsAwayForSport(hod, next)).filter(row => row.team.endsWith(tag));
  assert.deepEqual(following.map(row => [row.student, row.activity]), [["Neel Das", "travel"]], "travel spans both days; training is not time away");
  assert.deepEqual((await studentsAwayForSport(hod, isoDay(40))).filter(row => row.team.endsWith(tag)), []);
  for (const alias of ["admin", "principal", "student"]) assert.deepEqual(await studentsAwayForSport(as.get(alias)!, day), [], alias);
  const teacher=as.get("faculty")!;
  const teaching=(await studentsAwayForSport(teacher,day)).filter(row=>row.team.endsWith(tag));
  assert.deepEqual(teaching.map(row=>row.student),["Asha Sen"],"only the teacher's own affected learner is listed");
  assert.deepEqual(teaching[0].classes.map(row=>row.title),["Introduction to Programming · Section A"]);
  const neel=as.get("outsider")!.account;
  assert.ok((await owner.query(`SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE r.institution_id=$1 AND r.account_id=$2
    AND r.role='student' AND r.ended_at IS NULL AND c.department_id=$3 AND r.offering_id<>$4`,[i,neel,fixtures.department,fixtures.offering])).rowCount,
    "the excluded learner shares the department but is not in this teacher's affected class");
  assert.ok(!teaching.some(row=>row.student==="Neel Das"));
  const otherRoom=randomUUID(),otherClass=randomUUID(),otherBatch=randomUUID(),asha=as.get("student")!.account,replacement=as.get("replacement")!.account;
  const hadStudent=!!(await owner.query("SELECT 1 FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'",[i,fixtures.otherOffering,asha])).rowCount;
  const hadTeacher=!!(await owner.query("SELECT 1 FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'",[i,fixtures.otherOffering,replacement])).rowCount;
  try{
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student'),($1,$2,$4,'faculty') ON CONFLICT DO NOTHING",[i,fixtures.otherOffering,asha,replacement]);
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Fictional private other class','room','Fictional')",[i,otherRoom]);
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,$2,o.id,o.section_id,$3,$4,$5::tstzrange,'published',$3,now() FROM offering o WHERE o.institution_id=$1 AND o.id=$6`,
      [i,otherClass,replacement,otherRoom,range(day,"11:00","12:00"),fixtures.otherOffering]);
    assert.deepEqual((await studentsAwayForSport(teacher,day)).find(row=>row.student==="Asha Sen")?.classes.map(row=>row.title),["Introduction to Programming · Section A"],"other teachers' classes remain private");
    const {rows:[batch]}=await owner.query<{section_id:string;number:number}>(`SELECT o.section_id,n AS number FROM offering o CROSS JOIN generate_series(1,9) n
      WHERE o.institution_id=$1 AND o.id=$2 AND NOT EXISTS (SELECT 1 FROM lab_batch b WHERE b.institution_id=o.institution_id AND b.section_id=o.section_id AND b.number=n) ORDER BY n LIMIT 1`,[i,fixtures.otherOffering]);
    await owner.query("INSERT INTO lab_batch (institution_id,id,section_id,number,name,created_by) VALUES ($1,$2,$3,$4,'Fictional private batch',$5)",[i,otherBatch,batch.section_id,batch.number,replacement]);
    await owner.query("UPDATE class_session SET batch_id=$3,batch_number=$4 WHERE institution_id=$1 AND id=$2",[i,otherClass,otherBatch,batch.number]);
    assert.deepEqual((await studentsAwayForSport(hod,day)).find(row=>row.student==="Asha Sen")?.classes.map(row=>row.title),["Introduction to Programming · Section A"],"the department report excludes a lab batch the learner does not belong to");
  }finally{
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2",[i,otherClass]);await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2",[i,otherRoom]);await owner.query("DELETE FROM lab_batch WHERE institution_id=$1 AND id=$2",[i,otherBatch]);
    if(!hadStudent)await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'",[i,fixtures.otherOffering,asha]);
    if(!hadTeacher)await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'",[i,fixtures.otherOffering,replacement]);
  }
  assert.deepEqual(await studentsAwayForSport({...teacher,institution:fixtures.otherInstitution},day),[]);
  await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'",[i,fixtures.offering,teacher.account]);
  try{assert.deepEqual((await studentsAwayForSport(teacher,day)).filter(row=>row.team.endsWith(tag)),[]);}finally{await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'",[i,fixtures.offering,teacher.account]);}
  await owner.query("UPDATE department SET active=false WHERE institution_id=$1 AND id=$2",[i,fixtures.department]);
  try{assert.deepEqual(await studentsAwayForSport(teacher,day),[]);assert.deepEqual(await studentsAwayForSport(hod,day),[]);}finally{await owner.query("UPDATE department SET active=true WHERE institution_id=$1 AND id=$2",[i,fixtures.department]);}
  await assert.rejects(studentsAwayForSport(hod, "not a day"));
});
