-- Rider phone fixes expire on the same horizon as read eligibility, independent
-- of whether a trip ends, a rider revokes consent, or a bus signal recovers.
CREATE INDEX transport_backup_fix_age ON public.transport_backup_fix (sampled_at);

CREATE OR REPLACE FUNCTION public.transport_scheduled_maintenance()
RETURNS TABLE (positions_removed bigint,office_messages bigint,driver_reminders bigint)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH expired_backup AS (
    SELECT institution_id,trip_id,student_id
    FROM public.transport_backup_fix
    WHERE sampled_at < statement_timestamp()-interval '30 seconds'
    ORDER BY sampled_at,institution_id,trip_id,student_id
    LIMIT 10000 FOR UPDATE SKIP LOCKED
  ), removed_backup AS (
    DELETE FROM public.transport_backup_fix b USING expired_backup e
    WHERE (b.institution_id,b.trip_id,b.student_id)=(e.institution_id,e.trip_id,e.student_id)
    RETURNING 1
  )
  SELECT v.positions_removed,v.office_messages,public.transport_driver_enqueue_reminders()
  FROM public.transport_scheduled_maintenance_v1() v;
$$;
REVOKE ALL ON FUNCTION public.transport_scheduled_maintenance() FROM PUBLIC,nexus_app;
GRANT EXECUTE ON FUNCTION public.transport_scheduled_maintenance() TO nexus_worker;
