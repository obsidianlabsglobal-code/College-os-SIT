/**
 * SQL: how many of a class's revisions after `revision` only handed it to another teacher. `session` is a class_session alias. A
 * handover raises the revision, so a page opened before it is refused, but it is not news to students: a move or a new room
 * they were not told about yet is still the latest change to where and when the class is.
 */
export const handedOverSince = (session: string, revision: string) => `(SELECT count(DISTINCT ho.revision)::int FROM audit_event ho WHERE ho.institution_id=${session}.institution_id
  AND ho.entity_id=${session}.id AND ho.action='class.teacher_handed_over' AND ho.revision>${revision} AND ho.revision<=${session}.revision)`;
