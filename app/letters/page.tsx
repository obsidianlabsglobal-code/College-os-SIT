import { notFound } from "next/navigation";
import { account, scope, workspaces } from "../../lib/scope";
import { Chrome, roleLabels } from "../chrome";
import { ExperienceHeading } from "../experience/heading";
import { prefill } from "../../lib/ask/prefill";
import { FilledNote } from "../search/filled-note";
import { quickDays } from "../../lib/quick-days";
import { viewerLocale } from "../../lib/locale-format";
import { LetterBuilder } from "./letter-builder";

export const metadata = { title: "Letter drafts" };

export default async function Letters({searchParams}:{searchParams:Promise<Record<string,string|undefined>>}) {
  const params=await searchParams;
  const [user,current]=await Promise.all([account(),scope(params.institution,params.role)]);
  const workspace=(await workspaces(user.id)).find(option=>option.id===current.institution && option.role===current.role);
  if(!workspace)notFound();
  const asked=prefill(params,"letter");
  return <Chrome user={user} current={current} section="/letters">
    <ExperienceHeading title="Letter drafts" context="Choose the days, read the letter and send it to the office. You can take it back until the office takes it up." />
    <FilledNote show={asked.asked} button="Send to the office" />
    <LetterBuilder days={quickDays(workspace.timezone,viewerLocale())} key={`${workspace.id}:${workspace.role}:${JSON.stringify(asked)}`} start={{type:asked.kind==="permission"?"permission":"leave",from:asked.from,through:asked.to}} institution={workspace.name} person={user.name} affiliation={roleLabels[current.role]}
      context={current.role === "admin" || current.role === "principal" ? undefined : {institution:current.institution,role:current.role}}/>
  </Chrome>;
}
