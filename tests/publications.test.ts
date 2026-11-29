// covers: FC-022
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { ZodError } from "zod";
import { db } from "../lib/db";
import { addPublication, apa, ieee, parseAuthors, parseIdentifier, publicationDepartments, removePublication, searchPublications } from "../lib/publications";
import { fixtures } from "../scripts/fixtures";
import { actor, owner } from "./aura-catalog-support";

after(async () => { await Promise.all([owner.end(), db.end()]); });

test("citations are deterministic IEEE and APA text built from the stored fields", () => {
  assert.deepEqual(parseAuthors("Sen, Asha Kumari; Riya Rao\nIyer, Dev-Anand"),
    [{ family: "Sen", given: "Asha Kumari" }, { family: "Rao", given: "Riya" }, { family: "Iyer", given: "Dev-Anand" }]);
  assert.deepEqual(parseIdentifier("https://doi.org/10.5555/abc.123"), { doi: "10.5555/abc.123", url: null });
  assert.deepEqual(parseIdentifier("doi: 10.5555/X(1)"), { doi: "10.5555/X(1)", url: null });
  assert.deepEqual(parseIdentifier("https://repository.example.org/paper/7"), { doi: null, url: "https://repository.example.org/paper/7" });
  for (const bad of ["http://example.org/a", "ftp://example.org", "https://user:pw@example.org/a", "10.12/short", "javascript:alert(1)", "https://localhost/x"]) assert.equal(parseIdentifier(bad), null, bad);

  const article = { kind: "article" as const, title: "Low-power sensing for campus buses", authors: parseAuthors("Sen, Asha Kumari; Rao, Riya; Iyer, Dev-Anand"),
    year: 2025, venue: "Fictional Journal of Embedded Systems", volume: "12", issue: "3", pages: "45–58", doi: "10.5555/fje.2025.12", url: null };
  assert.equal(ieee(article), "A. K. Sen, R. Rao, and D.-A. Iyer, “Low-power sensing for campus buses,” Fictional Journal of Embedded Systems, vol. 12, no. 3, pp. 45–58, 2025, doi: 10.5555/fje.2025.12.");
  assert.equal(apa(article), "Sen, A. K., Rao, R., & Iyer, D.-A. (2025). Low-power sensing for campus buses. Fictional Journal of Embedded Systems, 12(3), 45–58. https://doi.org/10.5555/fje.2025.12");
  assert.equal(ieee(article), ieee({ ...article }), "Same fields, same citation");

  const paper = { kind: "conference" as const, title: "Can students map Wi-Fi coverage?", authors: parseAuthors("Riya Rao; Dev Iyer"), year: 2024,
    venue: "Fictional Conference on Campus Computing", volume: null, issue: null, pages: "7", doi: null, url: "https://proceedings.example.org/fccc/7" };
  assert.equal(ieee(paper), "R. Rao and D. Iyer, “Can students map Wi-Fi coverage?” in Proc. Fictional Conference on Campus Computing, 2024, p. 7. [Online]. Available: https://proceedings.example.org/fccc/7");
  assert.equal(apa(paper), "Rao, R., & Iyer, D. (2024). Can students map Wi-Fi coverage? In Fictional Conference on Campus Computing (p. 7). https://proceedings.example.org/fccc/7");

  const book = { ...paper, kind: "book" as const, title: "Fictional circuits", authors: parseAuthors("Plato"), venue: "Fictional Press", pages: null };
  assert.equal(ieee(book), "Plato, Fictional circuits. Fictional Press, 2024. [Online]. Available: https://proceedings.example.org/fccc/7");
  assert.equal(apa(book), "Plato. (2024). Fictional circuits. Fictional Press. https://proceedings.example.org/fccc/7");

  const many = { ...article, authors: Array.from({ length: 21 }, (_, n) => ({ family: `Author${n + 1}`, given: "Test" })) };
  assert.match(ieee(many), /^T\. Author1 et al\., “/);
  assert.match(apa(many), /^Author1, T\., .*Author19, T\., \. \. \. Author21, T\. \(2025\)\./);
  assert.ok(!apa(many).includes("Author20"));
});

test("faculty keep a department library with provenance; search stays within visible departments and the tenant", async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  const [faculty, colleague, hod, principal, office, student] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"),
    actor("hod", "hod"), actor("principal", "principal"), actor("admin", "admin"), actor("student", "student")]);
  const forged = { ...faculty, institution: fixtures.otherInstitution };
  const tag = randomBytes(4).toString("hex");
  const prefix = `Fictional FC-022 ${tag}`;
  const doi = `10.5555/nexus.${tag}`;
  const base = { department: fixtures.department, kind: "article", title: `${prefix} adaptive bus arrival estimates`, authors: "Rao, Riya; Sen, Asha",
    year: "2025", venue: "Fictional Transport Letters", volume: "4", issue: "2", pages: "10-18", identifier: `https://doi.org/${doi}`,
    access: "open", sharing: "institution", source: "publisher", sourceNote: "Fictional author's page" };
  try {
    assert.deepEqual((await publicationDepartments(faculty)).map(d => d.id), [fixtures.department]);
    assert.deepEqual(await publicationDepartments(colleague), [], "A teacher with no current course adds to no department");
    assert.deepEqual((await publicationDepartments(hod)).map(d => d.id), [fixtures.department]);
    assert.deepEqual(await publicationDepartments(principal), []);

    // Validation of every field that reaches the database.
    for (const [field, value] of Object.entries({ identifier: "http://insecure.example.org/a", year: "1800", pages: "1-2-3", title: " ", authors: "",
      kind: "poster", access: "anyone", sharing: "public", source: "web", department: "not-a-uuid" })) {
      await assert.rejects(() => addPublication(faculty, { ...base, [field]: value }), ZodError, field);
    }
    await assert.rejects(() => addPublication(faculty, { ...base, extra: "x" }), ZodError);
    await assert.rejects(() => addPublication(faculty, { ...base, authors: "Sen, <script>" }), ZodError);

    // Roles, departments and tenant.
    for (const who of [student, principal, office, colleague, forged]) await assert.rejects(() => addPublication(who, base), /unavailable/);
    await assert.rejects(() => addPublication(faculty, { ...base, department: fixtures.otherDepartment }), /unavailable/, "Only departments the teacher teaches in");

    const first = await addPublication(faculty, base);
    assert.equal(first.created, true);
    const { rows: [row] } = await owner.query("SELECT doi,url,pages,added_by,source,source_note,author_text FROM publication WHERE institution_id=$1 AND id=$2", [fixtures.institution, first.id]);
    assert.deepEqual(row, { doi, url: null, pages: "10–18", added_by: faculty.account, source: "publisher", source_note: "Fictional author's page", author_text: "riya rao; asha sen" });
    assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='publication.added'", [fixtures.institution, first.id])).rowCount, 1);

    // Idempotent: the same DOI in the same department is one entry, also under concurrent adds.
    assert.deepEqual(await addPublication(faculty, { ...base, identifier: `doi:${doi.toUpperCase()}`, title: `${prefix} duplicate` }), { id: first.id, created: false });
    const raceDoi = `10.5555/race.${tag}`;
    const raced = await Promise.all([addPublication(faculty, { ...base, title: `${prefix} raced entry`, identifier: raceDoi }), addPublication(hod, { ...base, title: `${prefix} raced entry`, identifier: raceDoi })]);
    assert.equal(raced.filter(r => r.created).length, 1);
    assert.equal(raced[0].id, raced[1].id);

    const local = await addPublication(hod, { ...base, kind: "report", title: `${prefix} lab safety audit`, authors: "Dev Iyer", year: "2019", venue: "Fictional ECE Department",
      identifier: "https://reports.example.org/ece/safety", sharing: "department", access: "author", source: "department", sourceNote: "" });
    const { rows: [mech] } = await owner.query<{ id: string }>(`INSERT INTO publication (institution_id,department_id,kind,title,authors,author_text,year,venue,url,access,sharing,source,added_by)
      VALUES ($1,$2,'article',$3,'[{"family":"Roy","given":"Rohan"}]','rohan roy',2022,'Fictional Mechanics','https://mech.example.org/1','open','department','publisher',$4) RETURNING id`,
    [fixtures.institution, fixtures.otherDepartment, `${prefix} private mechanical study`, hod.account]);
    const { rows: [mechShared] } = await owner.query<{ id: string }>(`INSERT INTO publication (institution_id,department_id,kind,title,authors,author_text,year,venue,url,access,sharing,source,added_by)
      VALUES ($1,$2,'article',$3,'[{"family":"Roy","given":"Rohan"}]','rohan roy',2023,'Fictional Mechanics','https://mech.example.org/2','library','institution','library',$4) RETURNING id`,
    [fixtures.institution, fixtures.otherDepartment, `${prefix} shared mechanical study`, hod.account]);
    const { rows: [elsewhere] } = await owner.query<{ id: string }>(`INSERT INTO publication (institution_id,department_id,kind,title,authors,author_text,year,venue,url,access,sharing,source,added_by)
      VALUES ($1,$2,'article',$3,'[{"family":"Mehta","given":"Ira"}]','ira mehta',2023,'Fictional Other College','https://other.example.org/1','open','institution','publisher',$4) RETURNING id`,
    [fixtures.otherInstitution, fixtures.department, `${prefix} other college study`, hod.account]);

    const ids = async (who: typeof faculty, filters: Record<string, unknown> = { q: tag }) => (await searchPublications(who, filters)).map(p => p.id).sort();
    const sorted = (...list: string[]) => [...list].sort();
    assert.deepEqual(await ids(faculty), sorted(first.id, raced[0].id, local.id, mechShared.id), "Own department in full plus institution-shared entries");
    assert.deepEqual(await ids(hod), sorted(first.id, raced[0].id, local.id, mechShared.id));
    assert.deepEqual(await ids(principal), sorted(first.id, raced[0].id, mechShared.id), "The principal sees institution-shared entries only");
    assert.deepEqual(await ids(colleague), sorted(first.id, raced[0].id, mechShared.id), "A teacher outside the department sees shared entries only");
    for (const who of [student, office, forged]) assert.deepEqual(await ids(who), [], "No access for other roles or another tenant");
    for (const who of [faculty, hod, principal, colleague]) {
      const seen = await ids(who);
      assert.ok(!seen.includes(mech.id), "Another department's unshared entry stays there");
      assert.ok(!seen.includes(elsewhere.id), "Another college's entries never appear");
    }

    // Search by keyword, author and year; wildcards are literal.
    assert.deepEqual(await ids(faculty, { q: `${tag} bus arrival` }), [first.id]);
    assert.deepEqual(await ids(faculty, { q: tag, author: "asha sen" }), sorted(first.id, raced[0].id));
    assert.deepEqual(await ids(faculty, { q: tag, author: "Rohan" }), [mechShared.id]);
    assert.deepEqual(await ids(faculty, { q: tag, from: "2020", to: "2023" }), [mechShared.id]);
    assert.deepEqual(await ids(faculty, { q: tag, to: 2019 }), [local.id]);
    assert.deepEqual(await ids(faculty, { q: `${tag} %` }), []);
    assert.deepEqual(await ids(faculty, { q: `${tag}`, from: "" }), sorted(first.id, raced[0].id, local.id, mechShared.id));
    await assert.rejects(() => searchPublications(faculty, { from: 2024, to: 2020 }), ZodError);
    await assert.rejects(() => searchPublications(faculty, { year: 2024 }), ZodError);

    // Provenance and citations travel with each result.
    const found = (await searchPublications(faculty, { q: `${tag} adaptive` }))[0];
    assert.equal(found.added_by, "Riya Rao");
    assert.match(found.added_on, /^\d{2} [A-Z][a-z]{2} \d{4}$/);
    assert.equal(found.source, "publisher");
    assert.equal(found.own && found.removable, true);
    assert.match(ieee(found), new RegExp(`^R\\. Rao and A\\. Sen, “${prefix} adaptive bus arrival estimates,” Fictional Transport Letters, vol\\. 4, no\\. 2, pp\\. 10–18, 2025, doi: ${doi.replaceAll(".", "\\.")}\\.$`));
    assert.match(apa(found), new RegExp(`^Rao, R\\., & Sen, A\\. \\(2025\\)\\. ${prefix} adaptive bus arrival estimates\\. Fictional Transport Letters, 4\\(2\\), 10–18\\. https://doi\\.org/`));
    const shared = (await searchPublications(faculty, { q: `${tag} shared` }))[0];
    assert.equal(shared.own || shared.removable, false);

    // Removal: the person who added it or the department head, once; the row stays for provenance.
    await assert.rejects(() => removePublication(colleague, { publication: first.id }), /unavailable/);
    await assert.rejects(() => removePublication(principal, { publication: first.id }), /unavailable/);
    await assert.rejects(() => removePublication(faculty, { publication: local.id }), /unavailable/, "A teacher cannot remove a colleague's entry");
    await assert.rejects(() => removePublication(faculty, { publication: mechShared.id }), /unavailable/, "Nor another department's");
    await assert.rejects(() => removePublication(forged, { publication: first.id }), /unavailable/);
    await removePublication(faculty, { publication: first.id });
    await assert.rejects(() => removePublication(faculty, { publication: first.id }), /unavailable/);
    await removePublication(hod, { publication: raced[0].id });
    assert.deepEqual(await ids(faculty), sorted(local.id, mechShared.id));
    assert.equal((await owner.query("SELECT removed_by FROM publication WHERE institution_id=$1 AND id=$2", [fixtures.institution, first.id])).rows[0].removed_by, faculty.account);
    const again = await addPublication(faculty, base);
    assert.equal(again.created, true, "A removed entry can be added again");

    // Ended membership closes the library at once.
    await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='faculty'", [fixtures.institution, faculty.account]);
    try {
      assert.deepEqual(await ids(faculty), []);
      assert.deepEqual(await publicationDepartments(faculty), []);
      await assert.rejects(() => addPublication(faculty, { ...base, identifier: `10.5555/ended.${tag}` }), /unavailable/);
      await assert.rejects(() => removePublication(faculty, { publication: again.id }), /unavailable/);
    } finally {
      await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='faculty'", [fixtures.institution, faculty.account]);
    }
  } finally {
    await owner.query("DELETE FROM publication WHERE institution_id IN ($1,$2) AND title LIKE $3", [fixtures.institution, fixtures.otherInstitution, `${prefix}%`]);
  }
});
