import { expect,test,type Page } from "@playwright/test";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { changeClub } from "../lib/clubverse";
import { updateEventOperations } from "../lib/club-event-operations";
import { updateRecognition } from "../lib/club-recognition";
import { updateClubElection } from "../lib/club-elections";
import { updateClubProject } from "../lib/club-projects";
import { updateClubRecords } from "../lib/club-records";
import { officeAffiliateChange } from "../lib/club-affiliates";
import { changeResource } from "../lib/resource-booking";
import { demoEmail,demoPassword,fixtures } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { signOut } from "./sign-out";

const stamp=(offset:number)=>new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeStyle:"short",timeZone:"Asia/Kolkata"})
  .format(new Date(Date.now()+offset)).replace(" ","T");
const url=(id:string,role:Scope["role"])=>`/clubverse/${id}?institution=${fixtures.institution}&role=${role}`;
async function actor(owner:Client,alias:string,role:Scope["role"]):Promise<Scope> {
  const {rows:[row]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:row.id,role,institution:fixtures.institution};
}
async function signIn(page:Page,alias:string) {
  const out=page.getByRole("button", { name: "Your account" });
  if (await out.isVisible()) { await signOut(page); await expect(page).toHaveURL(/\/login$/); }
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(out).toBeVisible();
}
async function club(founder:Scope,office:Scope,category="service",template="volunteering-organization") {
  const id=await changeClub(founder,{operation:"draft",name:`Fictional operations club ${randomUUID().slice(0,8)}`,purpose:"College project activities.",
    rules:"Open to campus.",category,template,audience:"campus",joining:"open"});
  for (const [revision,next,who] of [[0,"submitted",founder],[1,"under_review",office],[2,"approved",office]] as const)
    await changeClub(who,{operation:"proposal",id,revision,next});
  return id;
}

for (const width of [390,1366]) {
  const size={width,height:width===390?844:768};
  // covers: CL-011, CL-033, CL-034, CL-036, CL-040, CL-045, CL-046, CL-050, CL-051
  test(`service event operations and office evidence at ${width}px`,async({page},info)=>{
    const owner=new Client({connectionString:process.env.MIGRATION_DATABASE_URL});
    await owner.connect();
    try {
      const founder=await actor(owner,"faculty","faculty"), office=await actor(owner,"admin","admin"), student=await actor(owner,"student","student");
      const id=await club(founder,office);
      await changeClub(student,{operation:"join",club:id});
      const title="Training library drive";
      const event=await changeClub(founder,{operation:"event-draft",club:id,title,location:"Library",requirements:"Wear comfortable shoes.",
        audience:"eligible",capacity:10,activity:"service",starts:stamp(3600000),ends:stamp(7200000)});
      const resource=await changeResource(office,{operation:"create",name:`Training equipment ${width} ${randomUUID().slice(0,5)}`,kind:"equipment",location:"Lab"});
      await changeResource(office,{operation:"grant",resource,account:office.account,days:2});
      const booking=await changeResource(founder,{operation:"request",event,resource});
      await changeResource(office,{operation:"confirm",booking,revision:0});
      for (const [revision,next,who] of [[0,"pending_approval",founder],[1,"approved",office],[2,"published",founder]] as const)
        await changeClub(who,{operation:"event-state",club:id,id:event,revision,next});
      await updateEventOperations(founder,{operation:"volunteer-shift",club:id,event,volunteer:student.account,duty:"Set up the reading area",
        starts:stamp(3900000),ends:stamp(4500000)});
      await updateEventOperations(founder,{operation:"event-material",club:id,event,title:"Programme v1",order:"Arrange shelves at the start.",promotion:"Bring a favorite book."});
      await page.setViewportSize(size);
      await page.setExtraHTTPHeaders({"x-forwarded-for":`198.18.81.${width===390?39:136}`});
      await signIn(page,"faculty");
      await page.goto(url(id,"faculty"));
      const article=page.locator("article").filter({has:page.getByRole("heading",{name:title,exact:true})}).first();
      await expect(article.getByText("Community service",{exact:true})).toBeVisible();
      await article.getByText("Volunteer assignments",{exact:true}).click();
      await expect(article.getByText("Set up the reading area",{exact:true})).toBeVisible();
      await article.getByText("Running order and promotion",{exact:true}).click();
      await expect(article.getByText("Awaiting office review",{exact:true})).toBeVisible();
      const finances=page.getByRole("region",{name:"Club finances"});
      await finances.getByText("Prepare a budget or sponsorship proposal").click();
      await finances.getByLabel("Proposal title").fill("Training supply budget");
      await finances.getByLabel("Amount in rupees").fill("10.50");
      await finances.getByLabel("Purpose and breakdown").fill("Fictional stationery.");
      await finances.getByRole("button",{name:"Submit to college office"}).click();
      await expect(finances.getByRole("heading",{name:"Training supply budget"})).toBeVisible();
      await finances.getByLabel("Proposal type").selectOption({label:"Sponsorship proposal"});
      await finances.getByLabel("Proposal title").fill("Training sponsor draft");
      await finances.getByLabel("Amount in rupees").fill("20");
      await finances.getByLabel("Purpose and breakdown").fill("Fictional sponsorship notes.");
      await finances.getByLabel("Sponsor organization (sponsorship only)").fill("Fictional Paper Mills");
      await finances.getByLabel("Message to the sponsor (sponsorship only)").fill("We invite you to support a fictional reading drive.");
      await finances.getByRole("button",{name:"Submit to college office"}).click();
      const sponsorDraft=finances.locator("article").filter({has:page.getByRole("heading",{name:"Training sponsor draft"})});
      await expect(sponsorDraft.getByText("We invite you to support a fictional reading drive.")).toBeVisible();
      await expect(sponsorDraft.getByText("Do not contact the sponsor until the college office approves this message.")).toBeVisible();
      await expect(sponsorDraft.getByRole("button",{name:"Record that I sent this message"})).toHaveCount(0);

      await signIn(page,"admin");
      await page.goto(url(id,"admin"));
      const adminEvent=page.locator("article").filter({has:page.getByRole("heading",{name:title,exact:true})}).first();
      await adminEvent.getByText("Running order and promotion",{exact:true}).click();
      const material=adminEvent.locator("section").filter({has:page.getByRole("heading",{name:"Programme v1"})});
      await material.getByLabel("Reason").fill("Approved in the fictional exercise.");
      await material.getByRole("button",{name:"Record materials decision"}).click();
      await expect(material.getByText("Approved",{exact:true})).toBeVisible();
      const budget=page.locator("article").filter({has:page.getByRole("heading",{name:"Training supply budget"})});
      await budget.getByLabel("Reason").fill("Budget reviewed in the exercise.");
      await budget.getByRole("button",{name:"Record office decision"}).click();
      await budget.getByText("Add spending evidence").click();
      await budget.getByLabel("Amount in rupees").fill("3.70");
      await budget.getByLabel("Office reference").fill("Fictional reference 7");
      await budget.getByLabel("What was documented?").fill("Supply purchase evidence.");
      await budget.getByRole("button",{name:"Record expenditure evidence"}).click();
      await expect(budget.getByText(/Fictional reference 7/)).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({path:info.outputPath(`club-service-${width}.png`),fullPage:true});

      await page.goto(`/clubverse/booking?institution=${fixtures.institution}&role=admin`);
      const item=page.locator("article").filter({has:page.getByRole("heading",{name:new RegExp(`^Training equipment ${width} `)})}).first();
      await item.getByLabel("Handover condition").fill("Fictional kit checked.");
      await item.getByRole("button",{name:"Record equipment handover"}).click();
      await expect(item.getByText(/Handed over/)).toBeVisible();
      await item.getByLabel("Reconciliation note").fill("Returned in working order.");
      await item.getByRole("button",{name:"Record equipment return"}).click();
      await expect(item.getByText(/Ready to use.*working order/)).toBeVisible();

      await changeClub(founder,{operation:"event-state",club:id,id:event,revision:3,next:"registration_open"});
      await changeClub(student,{operation:"register",club:id,id:event});
      await changeClub(founder,{operation:"event-state",club:id,id:event,revision:4,next:"registration_closed"});
      await owner.query("UPDATE club_event SET starts_at=now()-interval '10 minutes' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,event]);
      await changeClub(founder,{operation:"event-state",club:id,id:event,revision:5,next:"in_progress"});
      await changeClub(founder,{operation:"verify",club:id,id:event,person:student.account,note:"Fictional attendance."});
      await changeClub(founder,{operation:"event-state",club:id,id:event,revision:6,next:"completed"});
      await signIn(page,"faculty");
      await page.goto(url(id,"faculty"));
      const outcome=page.getByRole("region",{name:"Event outcome",exact:true});
      await outcome.getByLabel(/Outcome summary/).fill("Training outcome: new books are ready to use.");
      await outcome.getByRole("button",{name:"Publish outcome"}).click();
      await expect(outcome.getByText(/1 verified of 1 registrations/)).toBeVisible();
      await page.getByText("Club event outcomes",{exact:true}).click();
      await expect(page.getByText("Published outcome reports",{exact:true})).toBeVisible();
    } finally { await owner.end(); }
  });

  // covers: CL-005, CL-012, CL-014, CL-015, CL-016, CL-025, CL-026, CL-027, CL-032, CL-037, CL-039, CL-042, CL-047, CL-048, CL-049
  test(`college governance, projects and private affiliates at ${width}px`,async({page},info)=>{
    const owner=new Client({connectionString:process.env.MIGRATION_DATABASE_URL});
    await owner.connect();
    let office:Scope|undefined;
    let settingsChanged=false;
    let draftId:string|undefined;
    try {
      office=await actor(owner,"admin","admin");
      const founder=await actor(owner,"faculty","faculty"), student=await actor(owner,"student","student");
      const alumnus=await actor(owner,"tenant","student"), staff=await actor(owner,"principal","principal");
      const id=await club(founder,office,"academic","research-circle");
      const partner=await club(student,office,"service","student-leadership");
      await changeClub(student,{operation:"join",club:id});
      const project=await updateClubProject(founder,{operation:"project-create",club:id,kind:"research",title:"Fictional writing circle",purpose:"Mentor college writing."});
      await updateClubProject(founder,{operation:"project-member",club:id,project,email:demoEmail("student")});
      const research=await updateClubProject(student,{operation:"research-submit",club:id,project,title:"Draft article",manuscript:"Private fictional manuscript."});
      await updateClubProject(founder,{operation:"research-review",club:id,project,id:research,review:"Add one example."});
      const day=new Date(Date.now()+86400000).toLocaleDateString("sv-SE",{timeZone:"Asia/Kolkata"});
      const temp=await updateClubProject(founder,{operation:"project-create",club:id,kind:"temporary",title:"Fictional exhibition task team",
        purpose:"Plan the booth.",ends:day});
      await updateClubProject(founder,{operation:"project-offer",club:id,project:temp,partner,responsibility:"Prepare a demo station."});
      await updateClubProject(student,{operation:"project-offer-decision",club:partner,project:temp,decision:"accepted"});
      await updateClubProject(founder,{operation:"project-milestone",club:id,project,title:"Review first outline",due:day});
      const mid=(await owner.query<{id:string}>("SELECT id FROM club_project_milestone WHERE (institution_id,project_id)=($1,$2)",[fixtures.institution,project])).rows[0].id;
      await updateClubProject(founder,{operation:"project-milestone-done",club:id,project,id:mid});
      const achievement=await updateClubRecords(student,{operation:"achievement-claim",club:id,kind:"project",source:project,title:"Writing milestone"});
      await updateClubRecords(founder,{operation:"achievement-review",club:id,id:achievement,decision:"verified"});
      await changeClub(founder,{operation:"grant",club:id,person:student.account,kind:"officer",starts:day,ends:day});
      await updateRecognition(office,{operation:"recognition-policy",requirements:"Fictional policy for the browser rehearsal.",minimum:1,elections:"yes"});
      settingsChanged=true;
      const election=await updateClubElection(founder,{operation:"propose-election",club:id,title:"Next representative",first:founder.account,
        second:student.account,opens:stamp(3600000),closes:stamp(7200000)});
      await updateClubElection(office,{operation:"approve-election",club:id,election});
      await owner.query("UPDATE club_election SET opens_at=now()-interval '10 minutes' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,election]);
      const draftName=`Training founders ${width} ${randomUUID().slice(0,4)}`;
      draftId=await changeClub(founder,{operation:"draft",name:draftName,purpose:"Practice recognition.",rules:"Review by the office.",
        category:"service",template:"student-leadership",audience:"campus",joining:"approval"});
      await owner.query('UPDATE "user" SET "emailVerified"=true WHERE id=ANY($1::text[])',[[alumnus.account,staff.account]]);
      await officeAffiliateChange(office,{operation:"verify-affiliation",kind:"alumni",reference:"Fictional graduate roster",
        days:10,confirmed:"on",email:demoEmail("tenant")});
      await officeAffiliateChange(office,{operation:"verify-affiliation",kind:"staff",reference:"Fictional staff roster",
        days:10,confirmed:"on",email:demoEmail("principal")});
      const alumniTitle=`Training alumni circle ${width}`, staffTitle=`Training staff circle ${width}`;
      await officeAffiliateChange(office,{operation:"open-affiliate-community",kind:"staff",title:staffTitle,
        purpose:"Fictional office training.",notice:"Private staff welcome notice."});
      await officeAffiliateChange(office,{operation:"open-affiliate-community",kind:"alumni",title:alumniTitle,
        purpose:"Fictional mentoring.",notice:"Private alumni welcome notice."});

      await page.setViewportSize(size);
      await page.setExtraHTTPHeaders({"x-forwarded-for":`198.18.82.${width===390?39:136}`});
      await signIn(page,"faculty");
      await page.goto(url(id,"faculty"));
      const governance=page.getByRole("region",{name:"Club governance"});
      await governance.getByText("Recognition record",{exact:true}).click();
      await expect(governance.getByText(/Reviewed by/)).toBeVisible();
      await expect(governance.getByRole("heading",{name:"Next representative"})).toBeVisible();
      const grants=page.locator("section").filter({has:page.getByRole("heading",{name:"Officer grants",exact:true})});
      await expect(grants.getByText(/Scheduled$/)).toBeVisible();
      const projects=page.getByRole("region",{name:"Club projects and teams"});
      await projects.getByText("Private manuscript review",{exact:true}).click();
      await expect(projects.getByText("Faculty review: Add one example.")).toBeVisible();
      await expect(projects.getByRole("heading",{name:"Fictional exhibition task team"})).toBeVisible();
      await projects.getByText("Collaboration offers",{exact:true}).click();
      await expect(projects.getByText("Prepare a demo station.",{exact:true})).toBeVisible();
      const records=page.getByRole("region",{name:"Meetings, achievements and archives"});
      await records.getByText("Meetings and minutes",{exact:true}).click();
      await records.getByLabel("Meeting title").fill("Training club meeting");
      await records.getByLabel(/^Meeting date and time/).fill(stamp(3600000));
      await records.getByLabel("Venue or video link").fill("Main library");
      await records.getByLabel("Agenda").fill("Review project results.");
      await records.getByRole("button",{name:"Schedule a meeting"}).click();
      await expect(records.getByRole("heading",{name:"Training club meeting"})).toBeVisible();
      await records.getByText("Achievements",{exact:true}).click();
      await expect(records.getByRole("heading",{name:"Writing milestone"})).toBeVisible();
      await records.getByText("Community archive",{exact:true}).click();
      await records.getByLabel("Record title").fill("Training archive copy");
      await records.getByLabel("Approved source or office reference").fill("Fictional reference 9");
      await records.getByLabel("Archive summary").fill("Approved supplies plan is attached by reference.");
      await records.getByRole("button",{name:"Submit record for archival"}).click();
      await expect(records.getByRole("heading",{name:"Training archive copy"})).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({path:info.outputPath(`club-governance-${width}.png`),fullPage:true});

      const browse=(role:Scope["role"])=>`/clubverse?institution=${fixtures.institution}&role=${role}`;
      await page.goto(browse("faculty"));
      const policy=page.getByRole("region",{name:"Club recognition requirements"});
      await expect(policy.getByText("Fictional policy for the browser rehearsal.")).toBeVisible();
      const draft=page.locator("article").filter({has:page.getByRole("heading",{name:draftName,exact:true})});
      await draft.getByText("Founding members",{exact:true}).click();
      await draft.getByRole("textbox",{name:/account email/}).fill(demoEmail("student"));
      await draft.getByRole("button",{name:"Invite founding member"}).click();
      await expect(draft.getByText("Founding member · Invited",{exact:true})).toBeVisible();

      await signIn(page,"student");
      await page.goto(browse("student"));
      const invitations=page.getByRole("region",{name:"Founding invitations"});
      const invite=invitations.getByRole("listitem").filter({hasText:draftName});
      await invite.getByRole("button",{name:"Accept founding invitation"}).click();
      await expect(invite.getByText("Founding member · Accepted",{exact:true})).toBeVisible();
      await page.goto(url(partner,"student"));
      await expect(page.getByText(/Student leadership organization/).first()).toBeVisible();
      await page.goto(url(id,"student"));
      const ballot=page.getByRole("region",{name:"Club governance"});
      await ballot.getByRole("button",{name:"Cast ballot"}).click();
      await expect(ballot.getByText("Your ballot was recorded.")).toBeVisible();

      await signIn(page,"principal");
      await page.goto("/clubverse/affiliates");
      const staffGroup=page.locator("article").filter({has:page.getByRole("heading",{name:staffTitle})});
      await staffGroup.getByRole("button",{name:"Join community"}).click();
      await expect(staffGroup.getByText("Private staff welcome notice.")).toBeVisible();
      await expect(page.getByRole("heading",{name:alumniTitle})).toHaveCount(0);
      await signIn(page,"tenant");
      await page.goto("/clubverse/affiliates");
      const group=page.locator("article").filter({has:page.getByRole("heading",{name:alumniTitle})});
      await expect(group.getByText("Private alumni welcome notice.")).toHaveCount(0);
      await group.getByRole("button",{name:"Join community"}).click();
      await expect(group.getByText("Private alumni welcome notice.")).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    } finally {
      try {
        if (draftId) {
          // Remove only this test’s unfinished, fictional proposal and founding invitation.
          // Other browser journeys exercise creating a new proposal and must not see this draft.
          await owner.query("BEGIN");
          try {
            const fixture=[fixtures.institution,draftId];
            await owner.query("DELETE FROM club_founder_invite WHERE (institution_id,proposal_id)=($1,$2)",fixture);
            await owner.query("DELETE FROM club_proposal WHERE (institution_id,id)=($1,$2) AND state='draft'",fixture);
            await owner.query("COMMIT");
          } catch (error) {
            await owner.query("ROLLBACK");
            throw error;
          }
        }
        if (office && settingsChanged) await updateRecognition(office,{operation:"recognition-policy",requirements:"Use the standard review.",minimum:1,elections:"no"});
      } finally {
        await owner.end();
      }
    }
  });
}
