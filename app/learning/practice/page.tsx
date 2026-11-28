import { notFound } from "next/navigation";
import { account,scope,workspaceQuery } from "../../../lib/scope";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { LearningAdditions } from "../additions";

export default async function Practice({searchParams}:{searchParams:Promise<Record<string,string|undefined>>}) {
  const [params,user]=await Promise.all([searchParams,account()]);
  const actor=await scope(params.institution,params.role);
  if (actor.role!=="faculty") notFound();
  return <Chrome user={user} current={actor} section="/questions">
    <PageHeader title="Course practice" parent={{href:`/questions?${workspaceQuery(actor)}`,label:"Question bank"}}/>
    <LearningAdditions actor={actor} selected={params.planPage}/>
  </Chrome>;
}
