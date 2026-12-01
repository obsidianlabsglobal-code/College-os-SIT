// covers: AGHD-003, AGHD-005, AGHD-006
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db } from "../lib/db";
import { departmentSignupApprovals } from "../lib/department";
import { departmentResearchTeams } from "../lib/research-teams";
import { draftAlternatives, draftWeekPlan } from "../lib/timetable-planning";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import type { AgentPreview } from "../lib/aura/catalog/types";
import type { Scope } from "../lib/scope";
import { fixtures as f } from "../scripts/fixtures";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional records only; each test removes what it inserts.
after(async () => { await Promise.all([owner.end(), db.end()]); });
const i = f.institution, tag = randomUUID().slice(0, 8);
const section = (preview: AgentPreview | null | undefined, heading: string) => {
  const found = preview?.sections.find(part => part.heading === heading);
  assert.ok(found, `missing section ${heading}`);
  return found;
};
async function preview(scope: Scope, key: string, input: Record<string, unknown> = {}) {
  await clearRuns([scope]);
  const run = await agentRun(scope, await runAgent(scope, key, input));
  assert.equal(run?.state, "answered");
  assert.equal(run?.model_calls, 0);
  return run!;
}
const people = async () => {
  const [hod, faculty, replacement, student] = await Promise.all([actor("hod", "hod"), actor("faculty", "faculty"), actor("replacement", "faculty"), actor("student", "student")]);
  return { hod, faculty, replacement, student, tenantHod: { ...hod, institution: f.otherInstitution } };
};

test("department workflow shows counts and age of student sign-ups the department's teachers decide, without names", async () => {
  const { hod, faculty, tenantHod } = await people();
  const users = [randomUUID(), randomUUID(), randomUUID()], mechSection = randomUUID(), mechOffering = randomUUID();
  const sectionName = `Signup section ${tag}`;
  const mine = randomUUID();
  try {
    for (const [n, id] of users.entries()) await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, `Sign-up person ${n} ${tag}`, `${id}@nexus.example.invalid`]);
    await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3),($1,$4,$5)", [i, mine, sectionName, mechSection, `Mech signup ${tag}`]);
    await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, randomUUID(), f.course, mine, f.term]);
    await owner.query(`INSERT INTO offering (institution_id,id,course_id,section_id,term_id) SELECT institution_id,$2,course_id,$3,term_id FROM offering
      WHERE institution_id=$1 AND id=$4`, [i, mechOffering, mechSection, f.otherDepartmentOffering]);
    const signup = `INSERT INTO signup_request (institution_id,account_id,name,usn,semester,section_id,term_id,state,reason,decided_by,decided_at,created_at)
      VALUES ($1,$2,$3,$4,3,$5,$6,$7,$8,$9,$10,now()-$11::interval)`;
    await owner.query(signup, [i, users[0], `Fictional pending ${tag}`, `SU${tag.toUpperCase().slice(0, 6)}1`, mine, f.term, "pending", null, null, null, "9 days"]);
    await owner.query(signup, [i, users[1], `Fictional decided ${tag}`, `SU${tag.toUpperCase().slice(0, 6)}2`, mine, f.term, "rejected", "Fictional", faculty.account, new Date(), "12 days"]);
    await owner.query(signup, [i, users[2], `Fictional mech ${tag}`, `SU${tag.toUpperCase().slice(0, 6)}3`, mechSection, f.term, "pending", null, null, null, "2 days"]);

    const counts = (await departmentSignupApprovals(hod)).find(row => row.section === sectionName);
    assert.equal(counts?.pending, 1);
    assert.equal(counts?.decided, 1);
    assert.ok(!(await departmentSignupApprovals(hod)).some(row => row.section === `Mech signup ${tag}`), "another department's sections are not counted");
    assert.deepEqual(await departmentSignupApprovals(faculty), []);
    assert.deepEqual(await departmentSignupApprovals(tenantHod), []);

    const run = await preview(hod, "department-workflow");
    const item = section(run.preview, "Waiting with the office or teachers").items.find(row => row.title === `${sectionName}: 1 sign-up request`);
    assert.ok(item, "the section's waiting sign-ups are listed");
    assert.match(item.detail, /^Student sign-ups with teachers · Decided by the section's teachers or class mentor · 1 decided in the last 30 days · waiting 9 days/);
    assert.ok(section(run.preview, "Bottlenecks").items.some(row => row.title === "Student sign-ups with teachers"), "a week-old sign-up is a bottleneck");
    const text = JSON.stringify(run.preview);
    for (const hidden of [`Fictional pending ${tag}`, `SU${tag.toUpperCase().slice(0, 6)}1`, users[0], `Mech signup ${tag}`]) assert.ok(!text.includes(hidden), `${hidden} is not shown`);
    assert.ok(!section(run.preview, "Waiting for you, oldest first").items.some(row => row.title.includes(sectionName)), "the HOD does not decide sign-ups");
  } finally {
    await owner.query("DELETE FROM signup_request WHERE institution_id=$1 AND account_id=ANY($2)", [i, users]);
    await owner.query("DELETE FROM offering WHERE institution_id=$1 AND section_id=ANY($2)", [i, [mine, mechSection]]);
    await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=ANY($2)", [i, [mine, mechSection]]);
    await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [users]);
  }
});

test("research coordination shows team names and roles for the department's projects only", async () => {
  const { hod, faculty, student, tenantHod } = await people();
  const ids = { mine: randomUUID(), mech: randomUUID() };
  try {
    await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state) VALUES
      ($1,$2,$4,$6,$7,'Fictional','approved'),($1,$3,$5,$6,$8,'Fictional','approved')`, [i, ids.mine, ids.mech, f.department, f.otherDepartment, faculty.account, `Team project ${tag}`, `Mech team project ${tag}`]);
    await owner.query("INSERT INTO research_team (institution_id,project_id,title,capacity) VALUES ($1,$2,$3,4),($1,$4,$5,3)", [i, ids.mine, `Signal team ${tag}`, ids.mech, `Mech team ${tag}`]);
    await owner.query("INSERT INTO research_team_member (institution_id,project_id,student_id) VALUES ($1,$2,$3),($1,$4,$3)", [i, ids.mine, student.account, ids.mech]);

    const teams = await departmentResearchTeams(hod, [ids.mine, ids.mech]);
    assert.deepEqual(teams.map(row => [row.title, row.lead, row.members]), [[`Signal team ${tag}`, "Riya Rao", ["Asha Sen"]]]);
    assert.deepEqual(await departmentResearchTeams(faculty, [ids.mine]), [], "a teacher uses the existing team view, not this one");
    assert.deepEqual(await departmentResearchTeams(tenantHod, [ids.mine]), []);

    const run = await preview(hod, "research-coordination");
    const item = section(run.preview, "Research teams").items.find(row => row.title === `Signal team ${tag}`);
    assert.equal(item?.detail, `Team project ${tag} · Riya Rao (lead) · Asha Sen (student member) · 1 of 4 places taken`);
    const text = JSON.stringify(run.preview);
    assert.ok(!text.includes(`Mech team ${tag}`), "another department's team is not shown");
    assert.ok(!text.includes("@nexus.example.invalid"), "no contact details");
    await owner.query("UPDATE research_team_member SET ended_at=now() WHERE institution_id=$1 AND project_id=$2", [i, ids.mine]);
    assert.deepEqual((await departmentResearchTeams(hod, [ids.mine]))[0].members, [], "a member who left is not listed");
  } finally {
    await owner.query("DELETE FROM research_team_member WHERE institution_id=$1 AND project_id=ANY($2)", [i, Object.values(ids)]);
    await owner.query("DELETE FROM research_team WHERE institution_id=$1 AND project_id=ANY($2)", [i, Object.values(ids)]);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(ids)]);
  }
});

test("timetable optimization suggests free alternative times for clashing drafts and changes nothing", async () => {
  const { hod, faculty, replacement, tenantHod } = await people();
  const room = randomUUID(), sessions: string[] = [];
  const insert = async (offering: string, teacher: string, state: string, from: string, to: string) => {
    const id = randomUUID();
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange(now()+$6::interval,now()+$7::interval),$8,$4,CASE WHEN $8='draft' THEN NULL ELSE now() END
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, id, offering, teacher, room, from, to, state]);
    sessions.push(id);
    return id;
  };
  try {
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional block')", [i, room, `Alternative room ${tag}`]);
    await insert(f.offering, faculty.account, "published", "9 days 3 hours", "9 days 4 hours");
    const clash = await insert(f.offering, faculty.account, "draft", "9 days 3 hours", "9 days 4 hours");
    const mech = await insert(f.otherDepartmentOffering, replacement.account, "draft", "9 days 3 hours", "9 days 4 hours");

    const found = await draftAlternatives(hod, [clash, mech]);
    assert.ok(found.length >= 1 && found.length <= 3 && found.every(row => row.draft === clash), "only the department's draft gets alternatives");
    const { rows: [check] } = await owner.query<{ busy: boolean; hour: number; dow: number; length: number }>(`SELECT
        EXISTS (SELECT 1 FROM class_session x WHERE x.institution_id=$1 AND x.id<>$2 AND x.state IN ('published','conducted','draft')
          AND (x.room_id=$3 OR x.faculty_id=$4) AND x.slot && tstzrange($5,$6)) AS busy,
        extract(hour FROM $5::timestamptz AT TIME ZONE 'Asia/Kolkata')::int AS hour,extract(isodow FROM $5::timestamptz AT TIME ZONE 'Asia/Kolkata')::int AS dow,
        extract(epoch FROM $6::timestamptz-$5::timestamptz)::int AS length`, [i, clash, room, faculty.account, found[0].starts_at, found[0].ends_at]);
    assert.deepEqual({ busy: check.busy, length: check.length }, { busy: false, length: 3600 }, "the alternative is free and the same length");
    assert.ok(check.hour >= 9 && check.hour < 17 && check.dow < 6, "on a weekday in teaching hours");
    assert.deepEqual(await draftAlternatives(faculty, [clash]), []);
    assert.deepEqual(await draftAlternatives(tenantHod, [clash]), []);

    const run = await preview(hod, "timetable-optimization", { days: "28" });
    assert.deepEqual(run.tools, ["draft_timetable", "draft_alternatives", "draft_week_plan"]);
    const item = section(run.preview, "Alternative times for clashing classes").items.find(row => row.title.startsWith("Introduction to Programming · Section A"));
    assert.match(item!.detail, /^Free: .*The office moves and publishes the class\.$/);
    assert.ok(!JSON.stringify(run.preview).includes("Engineering Mechanics"), "another department's drafts are not shown");
    const { rows } = await owner.query("SELECT id,state,revision FROM class_session WHERE institution_id=$1 AND id=ANY($2) ORDER BY id", [i, sessions]);
    assert.ok(rows.every(row => row.revision === 0) && rows.filter(row => row.state === "draft").length === 2, "nothing is moved or published");
  } finally {
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2)", [i, sessions]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
  }
});

test("timetable optimization plans one clash-free time for every clashing draft, checked against each other, and changes nothing", async () => {
  const { hod, faculty, tenantHod } = await people();
  const rooms = [randomUUID(), randomUUID(), randomUUID()], sessions: string[] = [];
  const insert = async (room: string, state: string, from: string, to: string) => {
    const id = randomUUID();
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange(now()+$6::interval,now()+$7::interval),$8,$4,CASE WHEN $8='draft' THEN NULL ELSE now() END
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, id, f.offering, faculty.account, room, from, to, state]);
    sessions.push(id);
    return id;
  };
  try {
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional block'),($1,$4,$5,'room','Fictional block'),($1,$6,$7,'room','Fictional block')",
      [i, rooms[0], `Plan room A ${tag}`, rooms[1], `Plan room B ${tag}`, rooms[2], `Plan room C ${tag}`]);
    // A published class and three drafts at the same hour with the same teacher and section, in three rooms: all three clash.
    await insert(rooms[0], "published", "10 days 3 hours", "10 days 4 hours");
    const drafts = [await insert(rooms[0], "draft", "10 days 3 hours", "10 days 4 hours"), await insert(rooms[1], "draft", "10 days 3 hours", "10 days 4 hours"),
      await insert(rooms[2], "draft", "10 days 3 hours", "10 days 4 hours")];

    // Checked one by one, each draft gets the same first free time, so taking them all would clash again.
    const separate = await draftAlternatives(hod, drafts);
    const firsts = drafts.map(id => separate.find(row => row.draft === id)!.starts_at.getTime());
    assert.equal(new Set(firsts).size, 1, "separate alternatives overlap each other");

    const plan = await draftWeekPlan(hod, drafts);
    assert.deepEqual(plan.unplaced, []);
    assert.deepEqual(plan.placed.map(row => row.draft).sort(), [...drafts].sort());
    for (const [index, row] of plan.placed.entries()) {
      assert.equal(row.ends_at.getTime() - row.starts_at.getTime(), 3_600_000, "same length");
      for (const other of plan.placed.slice(index + 1)) assert.ok(!(row.starts_at < other.ends_at && other.starts_at < row.ends_at), "moved classes do not overlap each other");
      const { rows: [check] } = await owner.query<{ busy: boolean }>(`SELECT EXISTS (SELECT 1 FROM class_session x WHERE x.institution_id=$1 AND x.id<>ALL($2)
        AND x.state IN ('published','conducted','draft') AND (x.faculty_id=$3 OR x.section_id=$4) AND x.slot && tstzrange($5,$6)) AS busy`,
        [i, drafts, faculty.account, f.section, row.starts_at, row.ends_at]);
      assert.equal(check.busy, false, "each planned time is free of the teacher's and section's other classes");
    }
    assert.deepEqual(await draftWeekPlan(faculty, drafts), { placed: [], unplaced: [] });
    assert.deepEqual(await draftWeekPlan(tenantHod, drafts), { placed: [], unplaced: [] });

    const run = await preview(hod, "timetable-optimization", { days: "28" });
    const items = section(run.preview, "Clash-free plan for all clashing classes").items.filter(row => row.title.startsWith("Introduction to Programming · Section A: move to"));
    assert.ok(items.length >= 3);
    assert.match(items[0].detail, /Free of every other move in this plan as well\. The office moves and publishes the class\.$/);
    const { rows } = await owner.query("SELECT state,revision FROM class_session WHERE institution_id=$1 AND id=ANY($2)", [i, sessions]);
    assert.ok(rows.every(row => row.revision === 0) && rows.filter(row => row.state === "draft").length === 3, "nothing is moved or published");
  } finally {
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2)", [i, sessions]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, rooms]);
  }
});
