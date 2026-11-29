import { db } from "../db";
import { accountInActiveDepartmentSql } from "../active-departments";
import type { Scope } from "../scope";
import { transportMemberSql } from "./catalog";

export type SearchableRoute = {
  id: string;
  code: string;
  label: string;
  direction: "inbound" | "outbound";
  stops: { id: string; label: string }[];
};

/** Only names already visible in the matching Transport workspace. No live data or people. */
export async function searchableRoutes(s: Scope): Promise<SearchableRoute[]> {
  if (s.role !== "student" && s.role !== "transport") return [];
  return (await db.query<SearchableRoute>(`SELECT r.id, r.code, r.label, r.direction,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.stop_id, 'label', p.label) ORDER BY p.stop_order)
     FROM transport_route_stop p WHERE (p.institution_id,p.route_id,p.revision)=(r.institution_id,r.id,r.published_revision)),'[]'::jsonb) AS stops
    FROM (SELECT * FROM transport_route r
      WHERE r.institution_id=$1 AND r.active AND ($3='transport' OR r.published_revision IS NOT NULL)
      ORDER BY r.code,r.direction,r.id LIMIT 100) r
    WHERE r.published_revision IS NOT NULL
    AND EXISTS (${transportMemberSql("$2", "$3")})
    AND (($3='student' AND ${accountInActiveDepartmentSql("$2")})
      OR ($3='transport' AND EXISTS (SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.active)))
    ORDER BY r.code,r.direction,r.id`, [s.institution, s.account, s.role])).rows;
}
