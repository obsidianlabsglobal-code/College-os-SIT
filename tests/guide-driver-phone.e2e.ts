// covers: ID-017
import "../scripts/environment";
import {test,expect,type Page} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {mkdirSync} from "node:fs";
import {Pool} from "pg";
import {fixtures as f} from "../scripts/fixtures";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";
import {changeTransportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip} from "../lib/transport/trips";
import {fictionalTransportRoutes} from "../lib/transport/demo-fixtures";
import {configureDriverPhone} from "../lib/transport/driver-phone";
import {checklist} from "../lib/transport/driver-workspace";
import {driverPhoneTour} from "../lib/guide-content";
import { heightOf } from "./support/size";

// ID-017 in the NEXUS Driver bus-phone app: a fresh fictional driver unlocks the phone and gets the tour once. Each step
// lights a real part of the driver console at 390 and 1366 (English, then Kannada); "Don't show again" is saved for the driver;
// a choice made offline closes the tour at once and is sent when the phone is back online; and the tour never opens
// or stays open during a trip, so SOS is never covered. Transport phase only (NEXUS_TRANSPORT_LOCAL_TEST=1, like
// tests/transport-driver.e2e.ts), because the driver API answers only over HTTPS or that loopback test mode.
const evidence="docs/evidence/guide-driver-phone-2026-12-01";
mkdirSync(evidence,{recursive:true});
const endpoint="/api/transport/driver";
const words={
  en:{counter:(n:number)=>new RegExp(`^Step ${n} of (\\d+)$`),next:"Next",back:"Back",skip:"Skip",done:"Done",again:"Don’t show again"},
  kn:{counter:(n:number)=>new RegExp(`^ಹಂತ ${n} / (\\d+)$`),next:"ಮುಂದೆ",back:"ಹಿಂದೆ",skip:"ಬಿಟ್ಟುಬಿಡಿ",done:"ಮುಗಿಯಿತು",again:"ಮತ್ತೆ ತೋರಿಸಬೇಡಿ"},
};

/** Walk every step forward and stop on the last one. Returns the step count shown. */
async function walk(page:Page,width:number,lang:"en"|"kn"){
  const height=width===390?844:768,w=words[lang];
  await page.setViewportSize({width,height});
  const tour=page.locator("dialog.guide-tour");
  await expect(tour.getByRole("heading",{name:driverPhoneTour[0][lang].title})).toBeVisible();
  const counter=tour.locator(".guide-card p.meta");
  const titles=new Set(driverPhoneTour.map(step=>step[lang].title));
  let shot=false,total=0;
  for(let n=1;;n++){
    await expect(counter).toHaveText(w.counter(n));
    total=Number((await counter.textContent())!.match(w.counter(n))![1]);
    // Not on a trip and nothing checked yet: every part is on the screen, so all steps are counted.
    expect(total).toBe(driverPhoneTour.length);
    const title=(await tour.getByRole("heading",{level:2}).textContent())!;
    expect(titles.has(title),`"${title}" is a bus-phone step`).toBe(true);
    // SOS exists only during a trip, and the tour never shows then.
    await expect(page.locator(".driver-sos")).toHaveCount(0);
    // A step without a part of its own lights nothing; the mark of the step before goes a moment after the words change.
    const target=page.locator("[data-guide-target]"),lit=driverPhoneTour.some(step=>step[lang].title===title&&step.target);
    await expect(target).toHaveCount(lit?1:0);
    if(lit){
      await expect.poll(async()=>{
        const [t,s]=[await target.boundingBox(),await page.locator(".guide-spotlight").boundingBox()];
        return !!t&&!!s&&s.x<=t.x+1&&s.y<=t.y+1&&s.x+s.width>=t.x+t.width-1&&s.y+s.height>=t.y+t.height-1;
      },{message:`${width}px: the spotlight surrounds "${title}"`}).toBe(true);
    }
    await expect.poll(async()=>{
      const c=await page.locator(".guide-card").boundingBox();
      return !!c&&c.x>=0&&c.y>=0&&c.x+c.width<=width&&c.y+c.height<=height;
    },{message:`${width}px: the card for "${title}" is on the screen`}).toBe(true);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth),"no horizontal overflow").toBe(width);
    expect(await page.evaluate(()=>!!document.activeElement?.closest("dialog.guide-tour")),"focus stays in the tour").toBe(true);
    for(const button of await tour.getByRole("button").all()) expect(await heightOf(button)).toBeGreaterThanOrEqual(44);
    if(!shot&&lit){
      let last="";
      await expect.poll(async()=>{const b=JSON.stringify(await page.locator(".guide-spotlight").boundingBox());const still=b===last;last=b;return still;},
        {intervals:[300]}).toBe(true);
      await page.screenshot({path:`${evidence}/driver-phone-${lang}-${width}.png`,scale:"css",caret:"initial",style:"nextjs-portal { visibility: hidden !important; }"});
      shot=true;
    }
    if(n===total)return total;
    // Next by keyboard: the arrow key on odd steps, the Next button on even ones.
    if(n%2)await page.keyboard.press("ArrowRight");
    else{await tour.getByRole("button",{name:w.next,exact:true}).focus();await page.keyboard.press("Enter");}
  }
}

test("NEXUS Driver bus phone shows its tour once, keeps an offline choice, and never covers SOS on a trip",async({page,context,request,baseURL})=>{
  test.skip(process.env.NEXUS_TRANSPORT_LOCAL_TEST!=="1","Explicit driver local test mode.");
  test.setTimeout(180_000);
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const grant=await grantFakeTransportOffice(owner);
  const scope={institution:f.institution,account:grant.account,role:"transport"} as const;
  const sid=randomUUID().slice(0,8),driver=`phone-tour-e2e-${sid}`,code="PTE"+sid,title="Fictional tour bus "+sid;
  const origin=new URL(baseURL??"http://127.0.0.1:3000").origin;
  const saved=async()=>(await owner.query("SELECT outcome FROM guide_phone_walkthrough WHERE institution_id=$1 AND account_id=$2",[f.institution,driver])).rows[0]?.outcome;
  const forget=()=>owner.query("DELETE FROM guide_phone_walkthrough WHERE account_id=$1",[driver]);
  let trip="",vehicle="";
  try{
    await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,'Fictional tour driver',$2,false)`,[driver,`${driver}@nexus.example.invalid`]);
    await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'driver')",[f.institution,driver]);
    const route=await changeTransportCatalog(scope,{operation:"create-route",code,title:"Fictional tour line",direction:"inbound"});
    await changeTransportCatalog(scope,{operation:"publish-stops",route,expected:0,stops:fictionalTransportRoutes[0].stops});
    vehicle=await changeTransportCatalog(scope,{operation:"create-vehicle",title,seats:36,capacity:40});
    const day=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    const weekday=new Date(day+"T00:00:00Z").getUTCDay()||7;
    const schedule=await changeTransportCatalog(scope,{operation:"create-schedule",route,vehicle,weekday,departure:"07:20"});
    trip=await changeTransportTrip(scope,{operation:"create-trip",schedule,day,mode:"simulated",driver});
    const enrollment=await configureDriverPhone(scope,{operation:"bind-driver-phone",vehicle,driver,primaryPin:"5832"});
    expect(enrollment).toBeTruthy();

    // Not unlocked, from another site, or an unknown choice: refused, nothing saved.
    expect((await request.post(endpoint,{data:{operation:"guide",outcome:"finished"},headers:{origin}})).status()).toBe(401);

    await page.setViewportSize({width:390,height:844});
    await page.goto("/driver");
    await page.getByRole("button",{name:"English"}).click();
    await page.getByLabel("Office enrollment code").fill(enrollment!);
    const bound=page.waitForResponse(r=>r.url().endsWith(endpoint)&&r.request().method()==="POST",{timeout:8000});
    await page.getByRole("button",{name:"Bind phone"}).click();
    expect((await bound).status()).toBe(200);
    await page.getByLabel("Four-digit PIN").fill("5832");
    await page.getByRole("button",{name:"Unlock"}).click();

    // 390, English: the first unlock opens the tour on its own.
    const tour=page.locator("dialog.guide-tour");
    await expect(tour).toBeVisible();
    expect((await page.request.post(endpoint,{data:{operation:"guide",outcome:"finished"},headers:{origin:"https://elsewhere.example"}})).status()).toBe(403);
    expect((await page.request.post(endpoint,{data:{operation:"guide",outcome:"hidden"},headers:{origin}})).status()).toBe(409);
    expect(await saved()).toBeUndefined();
    await walk(page,390,"en");
    const done=page.waitForResponse(r=>r.url().endsWith(endpoint)&&r.request().method()==="POST"&&(r.request().postData()??"").includes("\"guide\""),{timeout:8000});
    await tour.getByLabel(words.en.again).check();
    await tour.getByRole("button",{name:words.en.done,exact:true}).focus();
    await page.keyboard.press("Enter");
    await expect(tour).toBeHidden();
    expect((await done).status()).toBe(200);
    expect(await saved()).toBe("turned_off");
    expect((await owner.query("SELECT action,subject_id FROM audit_event WHERE actor_id=$1 AND action LIKE 'guide.%'",[driver])).rows)
      .toEqual([{action:"guide.phone_walkthrough_turned_off",subject_id:driver}]);
    await page.reload();
    // The simple screen: the one big button now leads to the pre-trip check (the check sits behind it).
    await expect(page.locator(".driver-go")).toBeVisible();
    await expect(tour).toHaveCount(0);

    // 1366, Kannada (the app's first language after a reload): walk to the end, step back, then skip with no connection.
    await forget();
    await page.setViewportSize({width:1366,height:768});
    await page.reload();
    await expect(tour).toBeVisible();
    await walk(page,1366,"kn");
    await page.keyboard.press("ArrowLeft");
    await expect(tour.locator(".guide-card p.meta")).toHaveText(words.kn.counter(driverPhoneTour.length-1));
    await context.setOffline(true);
    await tour.getByRole("button",{name:words.kn.skip,exact:true}).click();
    // Closing never waits for the network, and the tour does not come back while the choice waits.
    await expect(tour).toBeHidden({timeout:2000});
    await page.waitForTimeout(6000);
    await expect(tour).toHaveCount(0);
    expect(await saved()).toBeUndefined();
    expect(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("nexus-driver-tour-v1:")).map(k=>localStorage.getItem(k)))).toEqual(["skipped"]);
    await context.setOffline(false);
    await expect.poll(saved,{timeout:16000}).toBe("skipped");
    await expect.poll(()=>page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("nexus-driver-tour-v1:")).length),{timeout:8000}).toBe(0);
    await expect(tour).toHaveCount(0);

    // A trip starts while the tour is open: the tour closes without saving, and SOS is on top and can be pressed.
    await forget();
    await page.setViewportSize({width:390,height:844});
    await page.reload();
    await expect(tour).toBeVisible();
    const command=(operation:string,extra:Record<string,unknown>={})=>page.request.post(endpoint,{headers:{origin},data:{id:randomUUID(),trip,operation,...extra}});
    expect((await command("check",{results:Object.fromEntries(checklist.map(i=>[i,true]))})).status()).toBe(200);
    expect((await command("start")).status()).toBe(200);
    await expect(tour).toHaveCount(0,{timeout:12000});
    const sos=page.getByRole("button",{name:/Hold 2 seconds to send SOS/});
    await expect(sos).toBeVisible();
    await expect(sos).toBeEnabled();
    expect(await sos.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),"nothing covers SOS").toBe(true);
    expect(await saved(),"closing for a trip saves nothing; the tour comes back after the trip").toBeUndefined();
    await page.reload();
    await expect(sos).toBeVisible();
    await page.waitForTimeout(1000);
    await expect(tour).toHaveCount(0);
  }finally{
    await context.setOffline(false);
    if(trip){
      for(const table of ["transport_driver_command","transport_driver_check","transport_driver_message","transport_position","transport_trip_rider"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=$2`,[f.institution,trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    }
    if(vehicle)await owner.query("DELETE FROM transport_driver_phone WHERE institution_id=$1 AND vehicle_id=$2",[f.institution,vehicle]);
    await clearTransportFixture(owner,[code],[title],grant);
    await owner.query("DELETE FROM audit_event WHERE actor_id=$1",[driver]);
    await owner.query("DELETE FROM guide_phone_walkthrough WHERE account_id=$1",[driver]);
    await owner.query("DELETE FROM membership WHERE account_id=$1",[driver]);
    await owner.query('DELETE FROM "user" WHERE id=$1',[driver]);
    await owner.end();
  }
});
