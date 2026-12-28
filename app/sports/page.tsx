import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { sportsAction } from "../actions/sports";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { brackets, canOfficiate, eligibilityReason, sportCalendar, sportProfiles, sportsChoices, sportsOverview, sportVenueAvailability, tiebreakLabel, venues } from "../../lib/sports";
import { travelRequests } from "../../lib/sports-travel";
import { verifiedSportResults } from "../../lib/sport-profiles";
import { sportsTravelAction } from "../actions/sports-travel";
import { portfolioCandidates } from "../../lib/student-life";
import { DrawPreview, ExternalOpponents, SportsOperations, SportsPlanner, TrainingPlanner } from "./operations";
import { squadSportTrips } from "../../lib/sports-operations";
import { SportSpecialization } from "./specialization";
import { specializationFor } from "../../lib/sport-specialization";
import styles from "./sports.module.css";
import { departmentReviews } from "../../lib/sport-oversight";
import Link from "next/link";
import { viewerLocale, localeDateFormat } from "../../lib/locale-format";
import { StepFlow } from "../experience/step-flow";
import { MonthGrid } from "../experience/design-charts";
import { AvailabilityGrid, BracketTree, Checklist, dayIn, WeekGrid, weekFrom, type CheckItem } from "../experience/campus-life-charts";
import { availabilityHours, sportVenueGrid } from "../../lib/sports-availability";

const zone = "Asia/Kolkata";
// Trials stepper: the student's own trial request on its way to the coach's decision (display only; the bold state stays the text).
const trialSteps = (state: string) => ({ steps: ["Requested", "Coach decides", state === "declined" ? "Not selected" : "Selected"],
  current: state === "requested" ? 1 : 2, outcome: state === "selected" ? "resolved" as const : state === "declined" ? "declined" as const : undefined });
// Policy checklist: the team's joining rules from its own fields, ticked against the student's current enrolment.
function teamPolicy(t: { department: string | null; needs_enrolment: boolean; roster_evidence: boolean; trials_open: boolean }, student: boolean): CheckItem[] {
  const rule = t.department ? `Current enrolment in a ${t.department} course` : t.needs_enrolment ? "At least one current course enrolment" : "Open to every current student";
  const ruleMet = !t.department && !t.needs_enrolment ? true : t.roster_evidence;
  return [
    { key: "rule", label: rule, state: student ? (ruleMet ? "done" : "missing") : "rule" },
    { key: "trials", label: "Trials are open", state: student ? (t.trials_open ? "done" : "waiting") : "rule", detail: t.trials_open ? undefined : "The coach opens trials" },
    { key: "coach", label: "The coach decides who is selected", state: "rule" },
  ];
}

const levelLabel: Record<string, string> = { intramural: "Intramural", interdepartmental: "Interdepartmental", intercollege: "Intercollege" };
const venueLabel: Record<string, string> = { field: "Playing field", court: "Sports court", track: "Running track" };
const stateLabel: Record<string, string> = { requested: "Trial requested", selected: "Selected", declined: "Not selected" };
const travelLabel: Record<string, string> = { requested: "Waiting for the office", approved: "Approved", declined: "Declined", withdrawn: "Withdrawn" };

export const metadata = { title: "Sports" };

export default async function Sports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const student = current.role === "student";
  const [{ teams, tournaments, fixtures, standings }, choices, rooms, profiles, dates, portfolio, knockout, availability, travel, verifiedResults, squadTrips] = await Promise.all([
    sportsOverview(current), sportsChoices(current), venues(current), sportProfiles(current), sportCalendar(current),
    student ? portfolioCandidates(current) : [], brackets(current), sportVenueAvailability(current, { venue: params.venue, day: params.day }),
    travelRequests(current), verifiedSportResults(current), squadSportTrips(current),
  ]);
  const [reviews, venueGrid] = await Promise.all([departmentReviews(current, [...fixtures.map(f => f.id), ...teams.flatMap(t => t.training.map(x => x.id))]),
    sportVenueGrid(current, params.day)]);
  const reviewText = (id: string) => (reviews.get(id) ?? []).map(r => `${r.department}: ${r.decision === "concern" ? `concern · ${r.reason}` : "reviewed"}`).join(" · ");
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const timeOnly = localeDateFormat({ hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  const admin = current.role === "admin";
  const coached = teams.filter(t => t.coach_id === current.account);
  const internal = teams.filter(t => !t.external);
  const travelEntries = coached.flatMap(team => tournaments.filter(t => t.entries.some(e => e.id === team.id)).map(t => ({ value: `${team.id}|${t.id}`, label: `${team.name} · ${t.name}` })));
  const sports = [...new Set(internal.map(t => t.sport))].sort();
  const sportFilter = params.sport && sports.includes(params.sport) ? params.sport : "";
  const ready = student && params.trials === "eligible";
  const visibleTeams = internal.filter(t => (!sportFilter || t.sport === sportFilter) && (!ready || (t.trials_open && t.eligible && !t.my_state)));
  const myProfile = student ? profiles.find(p => p.student_id === current.account) : undefined;
  const specialization = specializationFor(current, profiles, teams);
  const achievements = portfolio.filter(p => p.source === "participation");
  const dateFormat = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "UTC" });
  // Month calendar links: the first season date of a day, or else its first match, carries that day's anchor.
  const dayAnchors = new Map<string, string>();
  for (const [id, day] of [...dates.map(d => [d.id, d.day] as const), ...fixtures.map(f => [f.id, dayIn(f.starts_at, zone)] as const)])
    if (![...dayAnchors.values()].includes(`day-${day}`)) dayAnchors.set(id, `day-${day}`);
  return <Chrome user={user} current={current} section="/sports">
    <PageHeader title="Sports" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context="Teams, trials, fixtures and standings. Standings count completed results only; who played is verified by the match official." />
    {current.role === "hod" && <p><Link href={`/sports/department?${workspaceQuery(current)}`}>Review your department&apos;s fixtures and see who is away</Link></p>}

    {admin && <section className="panel stack" aria-labelledby="sports-office">
      <h2 id="sports-office">Sports office</h2>
      <details><summary>New tournament</summary>
        <ActionForm action={sportsAction} context={current} operation="tournament" label="Create tournament">
          <label>Tournament name<input name="name" required maxLength={160} /></label>
          <label>Sport<input name="sport" required maxLength={60} /></label>
          <label>Level<select name="level" defaultValue="interdepartmental">{Object.entries(levelLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Format<select name="format"><option value="league">League</option><option value="knockout">Single elimination</option></select></label>
          <label>Tie-break rule (single elimination only)<select name="tiebreak" defaultValue=""><option value="">None yet</option>
            {Object.entries(tiebreakLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Starts<input type="date" name="starts_on" required /></label><label>Ends<input type="date" name="ends_on" required /></label>
        </ActionForm></details>
      <details><summary>Register a sports venue</summary>
        <ActionForm action={sportsAction} context={current} operation="venue" label="Register venue">
          <label>Sports venue name<input name="name" required maxLength={120} /></label>
          <label>Location<input name="location" required maxLength={200} /></label>
          <label>Venue type<select name="type">{Object.entries(venueLabel).map(([key, name]) => <option value={key} key={key}>{name}</option>)}</select></label>
        </ActionForm></details>
      <details><summary>New team or external opponent</summary>
        <ActionForm action={sportsAction} context={current} operation="team" label="Create team">
          <label>Team name<input name="name" required maxLength={120} /></label>
          <label>Team sport<input name="sport" required maxLength={60} /></label>
          <label>Department (department teams only)<select name="department" defaultValue=""><option value="">Open to all students</option>
            {choices.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
          <label><input type="checkbox" name="external" /> External opponent from another college</label>
        </ActionForm></details>
      {tournaments.length > 0 && <details><summary>Enter a team in a tournament</summary>
        <ActionForm action={sportsAction} context={current} operation="enter" label="Enter team">
          <label>Tournament<select name="tournament" required>{tournaments.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Team<select name="team" required>{teams.map(t => <option key={t.id} value={t.id}>{t.name} · {t.sport}</option>)}</select></label>
          <label>Seed (single elimination, optional)<input type="number" name="seed" min={1} max={32} /></label>
        </ActionForm></details>}
      <ExternalOpponents current={current} />
      {tournaments.length > 0 && <details><summary>Publish a season date</summary>
        <ActionForm action={sportsAction} context={current} operation="sportdate" label="Publish season date">
          <label>Season<select name="tournament" required>{tournaments.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Calendar title<input name="title" maxLength={120} required /></label>
          <label>Calendar date<input name="day" type="date" required /></label>
        </ActionForm></details>}
      {tournaments.some(t => t.format === "league") && <details><summary>Schedule a fixture</summary>
        <ActionForm action={sportsAction} context={current} operation="fixture" label="Schedule fixture">
          <label>Tournament<select name="tournament" required>{tournaments.filter(t => t.format === "league").map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Home team<select name="home" required>{teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Away team<select name="away" required>{teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Venue<select name="venue" required>{choices.venues.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
          <label>Official<select name="official" required>{choices.staff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Starts<input type="datetime-local" name="start" required /></label>
          <label>Length in minutes<input type="number" name="minutes" min={15} max={480} defaultValue={90} required /></label>
        </ActionForm></details>}
    </section>}

    <SportsPlanner current={current} params={params} tournaments={tournaments.filter(t=>t.format==="league")}
      teams={teams} venues={choices.venues} staff={choices.staff} />

    <TrainingPlanner current={current} params={params} teams={admin ? internal : coached} venues={rooms} />

    {specialization && <SportSpecialization current={current} specialization={specialization} audience={myProfile?.audience ?? null} />}

    <section className="panel stack" aria-labelledby="teams-title">
      <h2 id="teams-title">Teams</h2>
      <div className={styles.discovery}>
        <form className={styles.filters} action="/sports" method="get" aria-label="Find a sports team">
          <input type="hidden" name="institution" value={current.institution} />
          <input type="hidden" name="role" value={current.role} />
          <label>Filter by sport<select name="sport" defaultValue={sportFilter}><option value="">All sports</option>{sports.map(s => <option key={s}>{s}</option>)}</select></label>
          {student && <label><input type="checkbox" name="trials" value="eligible" defaultChecked={ready} /> Trials I can request now</label>}
          <button className="button secondary" type="submit">Apply filters</button><a href={`/sports?${workspaceQuery(current)}`}>Clear filters</a>
        </form>
      </div>
      <WeekGrid title="Training calendar for the next seven days" days={weekFrom(dayIn(new Date(), zone))}
        rows={visibleTeams.filter(t => t.training.length).map(t => ({ key: t.id, label: t.name }))}
        items={visibleTeams.flatMap(t => t.training.map(x => ({ key: x.id, row: t.id, day: dayIn(new Date(x.starts_at), zone),
          time: `${timeOnly.format(new Date(x.starts_at))} – ${timeOnly.format(new Date(x.ends_at))}`, text: x.venue, tone: "training" as const })))}
        note="Training for the teams you coach or play in. Each session is also listed under its team below." />
      {visibleTeams.length ? <ul className="items">{visibleTeams.map(t => <li key={t.id} id={`item-${t.id}`}><article aria-label={t.name} className="stack">
        <div className="row spread"><h3>{t.name}</h3><span className="tag">{t.sport}{t.department ? ` · ${t.department}` : ""}</span></div>
        <p className="meta">Coach: {t.coach ?? "not assigned"} · {t.selected} selected · Trials {t.trials_open ? "open" : "closed"}</p>
        {current.role === "student" && (t.my_state ? <><p><strong>{stateLabel[t.my_state]}</strong>{t.my_reason ? ` · ${t.my_reason}` : ""}</p><StepFlow {...trialSteps(t.my_state)} /></>
          : t.trials_open && (t.eligible ? <ActionForm action={sportsAction} context={current} operation="trial" label="Request a trial"><input type="hidden" name="team" value={t.id} /></ActionForm>
            : <p className="meta">No trial available for your current enrolment.</p>))}
        {student && <p className="meta">{eligibilityReason(t.department, t.needs_enrolment)}
          {(t.department || t.needs_enrolment) && (t.roster_evidence ? " Your current courses meet this rule." : " No matching enrolment was found. Ask the office if your enrolment is missing.")}</p>}
        {(student || admin) && !t.external && <Checklist title={student ? "Joining checklist" : "Joining rules"} items={teamPolicy(t, student)}
          words={{ done: "Met", waiting: "Not yet", missing: "Not met" }} />}
        {admin && !t.department && <details><summary>Competition eligibility</summary>
          <ActionForm action={sportsAction} context={current} operation="eligibility" label="Save eligibility rule" secondary>
            <input type="hidden" name="team" value={t.id} />
            <label><input type="checkbox" name="needs_enrolment" defaultChecked={t.needs_enrolment} /> Require at least one current course enrolment</label>
          </ActionForm></details>}
        {admin && <ActionForm action={sportsAction} context={current} operation="coach" label="Assign coach" secondary>
          <input type="hidden" name="team" value={t.id} />
          <label>Coach<select name="coach" required defaultValue={t.coach_id ?? ""}><option value="" disabled>Choose</option>
            {choices.teachers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label></ActionForm>}
        {t.coach_id === current.account && <>
          <ActionForm action={sportsAction} context={current} operation="trials" label={t.trials_open ? "Close trials" : "Open trials"} secondary>
            <input type="hidden" name="team" value={t.id} /><input type="hidden" name="open" value={String(!t.trials_open)} /></ActionForm>
          {t.requests.filter(r => r.state === "requested").map(r => <details key={r.student_id}><summary>Decide trial: {r.name}</summary>
            <ActionForm action={sportsAction} context={current} operation="decide" label="Record decision">
              <input type="hidden" name="team" value={t.id} /><input type="hidden" name="student" value={r.student_id} />
              <label>Decision<select name="decision" defaultValue="selected"><option value="selected">Select</option><option value="declined">Do not select</option></select></label>
              <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm></details>)}
        </>}
        {t.requests.some(r => r.state === "selected") && <div className="stack"><p className="meta">Squad</p>
          <ul className="row" style={{ listStyle: "none", padding: 0, flexWrap: "wrap" }}>{t.requests.filter(r => r.state === "selected").map(r => <li key={r.name} className="tag">{r.name}</li>)}</ul></div>}
        {t.training.length > 0 && <ul className="items">{t.training.map(x => <li key={x.id} className="meta">Training · {when.format(new Date(x.starts_at))} · {x.venue}{reviews.has(x.id) && ` · Department review: ${reviewText(x.id)}`}</li>)}</ul>}
        {t.announcements.length > 0 && <ul className="items">{t.announcements.map((a, i) => <li key={i}><p>{a.body}</p><p className="meta">{a.author} · {when.format(new Date(a.created_at))}</p></li>)}</ul>}
      </article></li>)}</ul> : <p>{internal.length ? "No teams match these filters." : "No teams yet."}</p>}
    </section>

    <section className="panel stack" aria-labelledby="sport-profile-title">
      <h2 id="sport-profile-title">Sporting profiles</h2>
      {student && <details><summary>Edit my sporting profile</summary>
        <ActionForm action={sportsAction} context={current} operation="profile" label="Save sporting profile">
          <label>My sport<input name="sport" required maxLength={60} defaultValue={myProfile?.sport} /></label>
          <label>Position or event<input name="position" required maxLength={100} defaultValue={myProfile?.position ?? ""} /></label>
          <label><input type="checkbox" name="visible" defaultChecked={myProfile?.visible} /> Share my sporting profile</label>
          <label>Who can see it<select name="audience" defaultValue={myProfile?.audience ?? "college"}>
            <option value="team">Only my team-mates and coach</option><option value="college">Everyone at my college</option></select></label>
          <label><input type="checkbox" name="show_position" defaultChecked={myProfile?.show_position ?? true} /> Show my position or event</label>
          {verifiedResults.length > 0 ? <fieldset><legend>Verified results to show</legend>
            {verifiedResults.map(r => <label key={r.fixture_id}><input type="checkbox" name="results" value={r.fixture_id}
              defaultChecked={myProfile?.results.some(x => x.fixture_id === r.fixture_id)} /> {r.label} · {r.score}</label>)}</fieldset>
            : <p className="meta">Results appear here once a match official verifies that you played.</p>}
          <p className="meta">Your name and sport are shown with whatever you choose. Leave sharing off to keep your profile private.</p>
        </ActionForm></details>}
      {myProfile && <p className="meta">{!myProfile.visible ? "Your profile is private to you."
        : myProfile.audience === "team" ? "Your profile is shared with your team-mates and coach." : "Your profile is shared with everyone at your college."}</p>}
      {profiles.some(p => p.visible) ? <ul className="items">{profiles.filter(p => p.visible).map(p =>
        <li key={p.student_id}><strong>{p.name}</strong><p className="meta">{[p.sport, p.position].filter(Boolean).join(" · ")}</p>
          {p.results.length > 0 && <ul className="items">{p.results.map(r => <li key={r.fixture_id} className="meta">Verified result: {r.label} · {r.score}</li>)}</ul>}
        </li>)}</ul> : <p className="empty-state">No shared player profiles yet.</p>}
    </section>

    {student && <section className="panel stack" aria-labelledby="sport-achievement-title">
      <h2 id="sport-achievement-title">My verified sporting achievements</h2>
      <p className="meta">Match officials verify who played. You choose which results appear in your portfolio.</p>
      {achievements.length ? <ul className="items record-cards">{achievements.map(p => <li key={p.source_id}>
        <h3>{p.title}</h3><p>{p.detail}</p>
        <ActionForm action={sportsAction} context={current} operation="achievement" label={p.included ? "Remove from my portfolio" : "Add to my portfolio"} secondary>
          <input type="hidden" name="fixture" value={p.source_id} /><input type="hidden" name="include" value={String(!p.included)} />
        </ActionForm></li>)}</ul> : <p className="empty-state">No verified appearances yet.</p>}
    </section>}

    <section className="panel stack" aria-labelledby="sport-season-title">
      <h2 id="sport-season-title">Season calendar</h2>
      {(() => {
        const entries = [...dates.map(d => ({ day: d.day, kind: "institution" })), ...fixtures.map(f => ({ day: dayIn(f.starts_at, zone), kind: "class" }))];
        if (!entries.length) return null;
        const today = dayIn(new Date(), zone), byDay: Record<string, string[]> = {};
        for (const e of entries) (byDay[e.day] ??= []).push(e.kind);
        const months = [...new Set(entries.map(e => e.day.slice(0, 7)))].sort();
        const shown = months.filter(m => m >= today.slice(0, 7)).slice(0, 2);
        const view = shown.length ? shown : months.slice(-1);
        const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
        return <div className="stack">
          {view.map(m => <div key={m} className="stack"><h3>{monthName(m)}</h3>
            <MonthGrid month={m} today={today} days={byDay} label={`Month view, ${monthName(m)}: ${entries.filter(e => e.day.startsWith(m)).length} dates and matches`} /></div>)}
          <p className="meta">Green dots are season dates and blue dots are matches. Choose a day to jump to its date below or its match under Fixtures and results.</p>
        </div>;
      })()}
      {dates.length ? <ul className="items nx-timeline">{dates.map(d => <li key={d.id} id={dayAnchors.get(d.id)}>
        <h3>{d.title}</h3><p><time className={styles.date} dateTime={d.day}>{dateFormat.format(new Date(d.day))}</time> · {d.tournament}</p>
        {admin && <ActionForm action={sportsAction} context={current} operation="dropdate" label="Unpublish date" secondary><input type="hidden" name="date" value={d.id} /></ActionForm>}
      </li>)}</ul> : <p className="empty-state">No season dates have been published.</p>}
    </section>

    {coached.length > 0 && <section className="panel stack" aria-labelledby="coach-title">
      <h2 id="coach-title">Coach tools</h2>
      <details><summary>Publish a training session</summary>
        <ActionForm action={sportsAction} context={current} operation="training" label="Publish training">
          <label>Team<select name="team" required>{coached.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Venue<select name="venue" required>{rooms.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
          <label>Starts<input type="datetime-local" name="start" required /></label>
          <label>Length in minutes<input type="number" name="minutes" min={15} max={480} defaultValue={60} required /></label>
        </ActionForm></details>
      <details><summary>Post a team announcement</summary>
        <ActionForm action={sportsAction} context={current} operation="announce" label="Post announcement">
          <label>Team<select name="team" required>{coached.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Announcement<textarea name="body" required maxLength={1000} /></label>
        </ActionForm></details>
    </section>}

    {(travel.length > 0 || travelEntries.length > 0) && <section className="panel stack" aria-labelledby="travel-title">
      <h2 id="travel-title">Team travel</h2>
      <p className="meta">Coaches ask the office before taking a squad to a tournament. The squad is the team&apos;s selected players when the request is sent.</p>
      {travelEntries.length > 0 && <details><summary>Ask to travel</summary>
        <ActionForm action={sportsTravelAction} context={current} operation="request" label="Send travel request">
          <label>Team and tournament<select name="entry" required>{travelEntries.map(e => <option key={e.value} value={e.value}>{e.label}</option>)}</select></label>
          <label>Destination<input name="destination" required maxLength={200} /></label>
          <label>Purpose<input name="purpose" required maxLength={500} /></label>
          <label>Departs<input type="datetime-local" name="departs" required /></label>
          <label>Returns<input type="datetime-local" name="returns" required /></label>
        </ActionForm></details>}
      {travel.length ? <ul className="items">{travel.map(t => <li key={t.id} id={`item-${t.id}`}><article aria-label={`${t.team} to ${t.destination}`} className="stack">
        <div className="row spread"><h3>{t.team} to {t.destination}</h3><span className={t.state === "requested" ? "tag tag-attention" : "tag"}>{travelLabel[t.state]}</span></div>
        <p className="meta">{t.tournament} · {when.format(t.departs)} to {when.format(t.returns)} · Coach {t.coach}</p>
        <p className="meta">{t.purpose} · Squad: {t.squad.join(", ")}</p>
        {t.reason && <p className="meta">Office: {t.reason}</p>}
        {admin && t.state === "requested" && <ActionForm action={sportsTravelAction} context={current} operation="decide" label="Record decision">
          <input type="hidden" name="travel" value={t.id} />
          <label>Decision<select name="decision" defaultValue="approved"><option value="approved">Approve</option><option value="declined">Decline</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm>}
        {t.mine && t.state === "requested" && <ActionForm action={sportsTravelAction} context={current} operation="withdraw" label="Withdraw request" secondary>
          <input type="hidden" name="travel" value={t.id} /></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No travel requests yet.</p>}
    </section>}

    <section className="panel stack" aria-labelledby="sports-venues-title">
      <h2 id="sports-venues-title">Sports venue availability</h2>
      <form className={styles.filters} method="get" action="/sports" aria-label="Check a sports venue">
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <label>Venue to check<select name="venue" defaultValue={params.venue ?? ""} required><option value="">Choose a venue</option>{rooms.map(v =>
          <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
        <label>Day to check<input name="day" type="date" required defaultValue={params.day} /></label><button className="button secondary" type="submit">Find free times</button>
      </form>
      {availability ? <div className="stack"><h3>{availability.name}</h3><p>{availability.location}{availability.type && ` · ${venueLabel[availability.type]}`}</p>
        <ul className="items">{availability.free.map(x => <li key={x.start.toISOString()}>Free: {timeOnly.format(x.start)} to {timeOnly.format(x.end)}</li>)}</ul>
        {!availability.free.length && <p className="empty-state">No free time on this day.</p>}<p className="meta">Free times are not reservations.</p>
      </div> : params.venue && <p className="empty-state">No availability found for that selection.</p>}
      {venueGrid.day && <AvailabilityGrid title="All sports venues by hour" day={venueGrid.day} hours={availabilityHours} venues={venueGrid.venues} />}
    </section>

    {tournaments.some(t => t.format === "knockout") && <section className="panel stack" aria-labelledby="sports-brackets-title">
      <h2 id="sports-brackets-title">Knockout brackets</h2>
      {tournaments.filter(t => t.format === "knockout").map(t => {
        const matches = knockout.filter(m => m.tournament === t.id);
        const last = Math.max(0, ...matches.map(m => m.round));
        return <div className="stack" key={t.id}>
          <h3>{t.name}</h3>
          {!matches.length && <p>The bracket has not been published.</p>}
          <p className="meta">Level scores: {t.tiebreak ? `settled by ${tiebreakLabel[t.tiebreak].toLowerCase()}` : "no tie-break rule set yet"}.</p>
          {admin && <details><summary>Tie-break rule</summary>
            <ActionForm action={sportsAction} context={current} operation="tiebreak" label="Save tie-break rule" secondary>
              <input type="hidden" name="tournament" value={t.id} />
              <label>How a level score is settled<select name="rule" defaultValue={t.tiebreak ?? "penalties"}>{Object.entries(tiebreakLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            </ActionForm></details>}
          {admin && !matches.length && t.entries.length > 0 && <details><summary>Seeds</summary>
            {t.entries.map(e => <ActionForm key={e.id} action={sportsAction} context={current} operation="seed" label={`Save seed for ${e.name}`} secondary>
              <input type="hidden" name="tournament" value={t.id} /><input type="hidden" name="team" value={e.id} />
              <label>Seed for {e.name}<input type="number" name="seed" min={1} max={32} defaultValue={e.seed ?? undefined} /></label>
            </ActionForm>)}</details>}
          {admin && !matches.length && <DrawPreview current={current} tournament={t.id} />}
          {admin && !matches.length && <ActionForm action={sportsAction} context={current} operation="bracket" label="Publish bracket">
            <input type="hidden" name="tournament" value={t.id} /><p className="meta">Enter 2 to 32 teams. Seeds are placed apart and the top seeds get byes when the field is not full. Without seeds, teams are paired alphabetically.</p>
          </ActionForm>}
          <BracketTree title={`${t.name} bracket`} matches={matches} />
          <div className={styles.rounds}>{[...new Set(matches.map(m => m.round))].map(round => <section className={styles.discovery} key={round}>
            <h4>{round === last ? "Final" : round === last - 1 ? "Semifinals" : `Round ${round}`}</h4>
            <ul className="items">{matches.filter(m => m.round === round).map(m => <li key={m.position}>
              {m.bye ? <p><strong>{m.home} · bye</strong></p> : <p><strong>{m.home ?? "Awaiting winner"} v {m.away ?? "Awaiting winner"}</strong></p>}
              <p>{m.bye ? `Advances: ${m.winner}` : m.winner ? `Winner: ${m.winner}` : m.starts_at ? when.format(m.starts_at) : "Not scheduled"}</p>
              {admin && m.home && m.away && !m.fixture_id && <details><summary>Schedule this match</summary>
                <ActionForm action={sportsAction} context={current} operation="bracketfixture" label="Schedule knockout match">
                  <input type="hidden" name="tournament" value={t.id} /><input type="hidden" name="round" value={m.round} /><input type="hidden" name="position" value={m.position} />
                  <label>Knockout venue<select name="venue" required>{choices.venues.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
                  <label>Match official<select name="official" required>{choices.staff.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
                  <label>Match starts<input type="datetime-local" name="start" required /></label>
                  <label>Match length in minutes<input type="number" name="minutes" min={15} max={480} defaultValue={90} required /></label>
                </ActionForm></details>}
            </li>)}</ul>
          </section>)}</div>
        </div>;
      })}
    </section>}

    <section className="panel stack" aria-labelledby="fixtures-title">
      <h2 id="fixtures-title">Fixtures and results</h2>
      {fixtures.length ? <ul className="items nx-timeline">{fixtures.map(f => <li key={f.id} id={dayAnchors.get(f.id)}><article aria-label={`${f.home} v ${f.away}`} className="stack">
        <div className="row spread"><h3>{f.home} v {f.away}</h3><span className="tag">{f.state === "completed" ? `${f.home_score}–${f.away_score}` : "Scheduled"}</span></div>
        <p className="meta">{f.tournament} · {when.format(f.starts_at)} · {f.venue} · Official {f.official}{f.revision > 1 ? ` · revised: ${f.result_reason}` : ""}</p>
        {f.tiebreak_home !== null && f.tiebreak_rule && <p className="meta">Level after full time · {tiebreakLabel[f.tiebreak_rule]} {f.tiebreak_home}–{f.tiebreak_away}</p>}
        {reviews.has(f.id) && <p className="meta">Department review · {reviewText(f.id)}</p>}
        {f.participants.length > 0 && <p className="meta">Played: {f.participants.map(p => p.name).join(", ")}</p>}
        {f.official_id === current.account && canOfficiate(current.role) && <details><summary>{f.state === "completed" ? "Revise result or verify players" : "Record result"}</summary>
          <ActionForm action={sportsAction} context={current} operation="result" label={f.state === "completed" ? "Revise result" : "Record result"}>
            <input type="hidden" name="fixture" value={f.id} />
            <label>{f.home} score<input type="number" name="home" min={0} required defaultValue={f.home_score ?? undefined} /></label>
            <label>{f.away} score<input type="number" name="away" min={0} required defaultValue={f.away_score ?? undefined} /></label>
            {f.format === "knockout" && (f.tiebreak_rule ? <fieldset><legend>{tiebreakLabel[f.tiebreak_rule]} (only if the score is level)</legend>
              <label>{f.home} {tiebreakLabel[f.tiebreak_rule].toLowerCase()} score<input type="number" name="tiebreak_home" min={0} defaultValue={f.tiebreak_home ?? undefined} /></label>
              <label>{f.away} {tiebreakLabel[f.tiebreak_rule].toLowerCase()} score<input type="number" name="tiebreak_away" min={0} defaultValue={f.tiebreak_away ?? undefined} /></label>
            </fieldset> : <p className="meta">No tie-break rule is set, so a level score cannot be recorded.</p>)}
            {f.state === "completed" && <label>Reason for revision<input name="reason" required maxLength={500} /></label>}
          </ActionForm>
          {f.state === "completed" && <ActionForm action={sportsAction} context={current} operation="participation" label="Verify players">
            <input type="hidden" name="fixture" value={f.id} />
            <fieldset><legend>Who played</legend>{teams.filter(t => t.id === f.home_team_id || t.id === f.away_team_id).flatMap(t => t.requests.filter(r => r.state === "selected"))
              .map(r => <label key={r.student_id}><input type="checkbox" name="students" value={r.student_id} /> {r.name}</label>)}</fieldset>
          </ActionForm>}
        </details>}
      </article></li>)}</ul> : <p className="empty-state">No fixtures yet.</p>}
    </section>

    {student && squadTrips.length > 0 && <section className="panel stack" aria-labelledby="squad-trips-title">
      <h2 id="squad-trips-title">My team trips</h2>
      <ul className="items">{squadTrips.map(t => <li key={t.id}><h3>{t.fixture}</h3>
        <p>{t.team} · {t.destination}</p><p>{when.format(t.depart_at)} to {when.format(t.return_at)}</p><p>College vehicle: {t.vehicle}</p></li>)}</ul>
    </section>}
    <SportsOperations current={current} teams={teams} fixtures={fixtures} />
    <section className="panel stack" aria-labelledby="standings-title">
      <h2 id="standings-title">Tournaments and standings</h2>
      {tournaments.some(t => t.format === "league") ? tournaments.filter(t => t.format === "league").map(t => <div key={t.id} className="stack">
        <h3>{t.name}</h3><p className="meta">{t.sport} · {levelLabel[t.level]} · {t.starts_on} to {t.ends_on}</p>
        <table className="standings"><caption className="sr-only">Standings for {t.name}</caption>
          <thead><tr><th scope="col">Team</th><th scope="col">P</th><th scope="col">W</th><th scope="col">D</th><th scope="col">L</th><th scope="col"><abbr title="Points scored">F</abbr></th><th scope="col"><abbr title="Points conceded">A</abbr></th><th scope="col">Pts</th></tr></thead>
          <tbody>{standings.filter(s => s.tournament_id === t.id).map(s => <tr key={s.team}><th scope="row">{s.team}</th><td>{s.played}</td><td>{s.won}</td><td>{s.drawn}</td><td>{s.lost}</td><td>{s.scored}</td><td>{s.conceded}</td><td>{s.points}</td></tr>)}</tbody>
        </table></div>) : <p className="empty-state">No league tournaments yet.</p>}
    </section>
  </Chrome>;
}
