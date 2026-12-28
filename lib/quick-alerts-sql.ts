// The one rule for "recent work" in a quick pass (lib/quick-alerts.ts). A job, phone alert or staff email belongs to a quick pass only when
//   1. quick alerts are on, for the server (quick_alert_pass.enabled) and for its college (channel_setting.quick_alerts, no row means on), and
//   2. it became due after they were last switched on, at most 10 minutes before the very first quick pass, and
//   3. it became due in the last 24 hours.
// Everything older stays queued exactly as it is for the nightly pass. No imports here: automation, push and channel-delivery all use it.

/** The moment recent work starts for a server that has not run a quick pass yet. */
export const quickSince = (q: string) => `coalesce(${q}.since,clock_timestamp()-interval '10 minutes')`;

/** `institution` and `due` are the row's college and the moment it became due (SQL expressions). */
export const quickWindow = (institution: string, due: string) => `EXISTS (SELECT 1 FROM quick_alert_pass qp LEFT JOIN channel_setting qc ON qc.institution_id=${institution}
  WHERE qp.enabled AND coalesce(qc.quick_alerts,true) AND ${due}>=greatest(${quickSince("qp")},qc.quick_alerts_since,clock_timestamp()-interval '24 hours'))`;

/** Safety reports and transport reports keep their own pace until the college approves who answers them: no quick pass touches them. */
export const heldCase = (institution: string, entity: string) => `EXISTS (SELECT 1 FROM case_record qk WHERE qk.institution_id=${institution}
  AND qk.id=${entity} AND qk.kind IN ('safety','transport_incident'))`;
