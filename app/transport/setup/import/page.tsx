import Link from "next/link";
import { notFound } from "next/navigation";
import { account, scope, workspaceQuery } from "../../../../lib/scope";
import { transportCatalog } from "../../../../lib/transport/catalog";
import { Chrome } from "../../../chrome";
import { PageHeader } from "../../../page-header";
import { RouteImport } from "../route-import";

export const metadata = { title: "Import routes" };

export default async function RouteSheetImport({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [p, user] = await Promise.all([searchParams, account()]);
  const s = await scope(p.institution, p.role);
  if (s.role !== "transport" || !(await transportCatalog(s))) notFound();
  const q = workspaceQuery(s);
  return <Chrome user={user} current={s} section="/transport">
    <PageHeader title="Import routes" parent={{ href: `/transport/setup?${q}`, label: "Get buses running" }}
      context="Bring routes and stops in from the sheet the transport office already keeps." />
    <RouteImport institution={s.institution} />
    <p className="nx-page-links"><Link className="button secondary" href={`/transport/setup/map?${q}`}>Check routes on the map</Link></p>
  </Chrome>;
}
