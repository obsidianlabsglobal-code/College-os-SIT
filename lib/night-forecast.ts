import { freshDays } from "./automation";
import { db } from "./db";

export type NightForecast = { students: number; most: number; over: number };
/** More than this for one person in one night is worth a look at what is waiting. */
export const MANY_ALERTS = 5;

/** The end of the next night run: the host starts it at some minute from 21:30 to 22:29 UTC (vercel.json), just after 3 in the morning in India. */
export const nextNight = `((date_trunc('day',(clock_timestamp() AT TIME ZONE 'UTC')-interval '22 hours 30 minutes')+interval '1 day 22 hours 30 minutes') AT TIME ZONE 'UTC')`;

/**
 * What waits for the next night run and would tell students something: how many of them, and the most that one gets. "At most", because the run
 * checks each thing again and a notice is counted for every student. Work whose own hour comes before that run counts too, like the reminder a day
 * before a deadline: where nobody opens the app in between, the run is what sends it. Too old, over, cancelled and paused things are left out as the run leaves them
 * out. The reminders that the run works out itself (a fee, a library book, low attendance) are not waiting anywhere yet, and the page says so.
 */
export async function nightForecast(institution: string): Promise<NightForecast> {
  const { rows: [row] } = await db.query<NightForecast>(`WITH due AS MATERIALIZED (SELECT j.rule_key,e.entity_id AS x,e.subject_id,j.institution_id
      FROM job j JOIN audit_event e ON e.institution_id=j.institution_id AND e.id=j.event_id
      WHERE j.institution_id=$1 AND ((j.status='queued' AND j.run_after<=${nextNight}) OR (j.status='running' AND j.lease_until<clock_timestamp())) AND clock_timestamp()-e.occurred_at<=make_interval(days=>coalesce(($2::jsonb->>j.rule_key)::int,36500))
        AND NOT EXISTS (SELECT 1 FROM automation_setting s WHERE s.institution_id=j.institution_id AND s.rule_key=j.rule_key AND s.state<>'active')),
    reach AS (
      SELECT r.account_id FROM due d JOIN class_session cs ON cs.institution_id=d.institution_id AND cs.id=d.x
        JOIN roster r ON r.institution_id=cs.institution_id AND r.offering_id=cs.offering_id AND r.role='student' AND r.ended_at IS NULL
        WHERE d.rule_key IN ('class-change-notify','class-cancel-notify','class-room-notify') AND upper(cs.slot)>=clock_timestamp()-interval '24 hours'
          AND cs.state=CASE WHEN d.rule_key='class-cancel-notify' THEN 'cancelled' ELSE 'published' END
      UNION ALL SELECT r.account_id FROM due d JOIN assignment a ON a.institution_id=d.institution_id AND a.id=d.x
        JOIN roster r ON r.institution_id=a.institution_id AND r.offering_id=a.offering_id AND r.role='student' AND r.ended_at IS NULL
        WHERE d.rule_key IN ('assignment-published-notify','assignment-deadline-reminder') AND a.published_at IS NOT NULL AND a.deadline>clock_timestamp()
          -- A reminder goes out a day ahead, and not to whoever has handed the work in.
          AND (d.rule_key='assignment-published-notify' OR a.deadline<=${nextNight}+interval '24 hours' AND NOT EXISTS (SELECT 1 FROM submission h
            WHERE h.institution_id=a.institution_id AND h.assignment_id=a.id AND h.student_id=r.account_id))
      UNION ALL SELECT s.student_id FROM due d JOIN submission s ON s.institution_id=d.institution_id AND s.id=d.x WHERE d.rule_key='grade-published-notify'
      UNION ALL SELECT k.student_id FROM due d JOIN attendance_correction k ON k.institution_id=d.institution_id AND k.id=d.x WHERE d.rule_key='attendance-correction-decided'
      UNION ALL SELECT q.student_id FROM due d JOIN service_request q ON q.institution_id=d.institution_id AND q.id=d.x WHERE d.rule_key IN ('request-resolved-notify','request-declined-notify')
      UNION ALL SELECT p.student_id FROM due d JOIN team_player p ON p.institution_id=d.institution_id AND p.team_id=d.x AND p.student_id=d.subject_id WHERE d.rule_key IN ('sport-selected-notify','sport-declined-notify')
      UNION ALL SELECT p.student_id FROM due d JOIN team_announcement ta ON ta.institution_id=d.institution_id AND ta.id=d.x
        JOIN team_player p ON p.institution_id=ta.institution_id AND p.team_id=ta.team_id AND p.state='selected' WHERE d.rule_key='sport-announcement-notify'
      UNION ALL SELECT m.account_id FROM due d JOIN case_record k ON k.institution_id=d.institution_id AND k.id=d.x
        JOIN membership m ON m.institution_id=k.institution_id AND m.account_id=k.opened_by AND m.role='student' AND m.ended_at IS NULL WHERE d.rule_key='case-closed-notify'
      UNION ALL SELECT m.account_id FROM due d JOIN notice n ON n.institution_id=d.institution_id AND n.id=d.x
        JOIN membership m ON m.institution_id=n.institution_id AND m.role='student' AND m.ended_at IS NULL
        WHERE d.rule_key='notice-published-notify' AND n.published_at IS NOT NULL AND (n.expires_on IS NULL OR n.expires_on>=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date)),
    each AS (SELECT count(*) AS n FROM reach GROUP BY account_id)
    SELECT count(*)::int AS students,coalesce(max(n),0)::int AS most,(count(*) FILTER (WHERE n>$3))::int AS over FROM each`, [institution, JSON.stringify(freshDays), MANY_ALERTS]);
  return row;
}
