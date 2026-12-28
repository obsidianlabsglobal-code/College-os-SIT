-- Carrying out an agreed request to delete one's data. The office never does it by hand: one office member checks what will go and what must
-- stay, types the person's name and asks a second person; the second person checks it again, types the name, and only then it happens, in one
-- step or not at all. There is no timer, and the app's own login cannot delete anything this file does not.
--
-- What happens to each table is written down here, one row for every way a table can hold something about a person. A new table without a row
-- fails tests/erasure.test.ts: add its rows in the migration that makes the table.
CREATE TABLE erasure_rule (
  position integer,
  table_name text NOT NULL,
  -- How the person is found: a column that names them, or a word for a longer way (condition says it).
  key text NOT NULL,
  -- delete: the rows go. blank: the rows stay, the person's words are replaced. keep: the rows stay and hold no words of theirs, only a
  -- reference to an account that no longer says who it was. account: the sign-in account, when no other college uses it. staff: only staff
  -- can be named here, and somebody who is, is not erased by this tool. none: the table is not about people.
  how text NOT NULL CHECK (how IN ('delete','blank','keep','account','staff','none')),
  part text CHECK (part IN ('contact','alerts','study','requests','care','clubs','bus','work','marks','money','trace','shared')),
  -- For table t: $1 college, $2 account, $3 email in small letters, $4 phone, $5 name on the college's records, $6 the address that replaces the email.
  condition text,
  change text,
  PRIMARY KEY (table_name,key),
  CHECK ((how IN ('delete','blank','keep','account')) = (condition IS NOT NULL AND part IS NOT NULL AND position IS NOT NULL)),
  CHECK (change IS NOT NULL OR how <> 'blank')
);
-- Text that stays in a row that stays, and why it says nothing about the person.
CREATE TABLE erasure_plain (table_name text NOT NULL, column_names text NOT NULL, why text NOT NULL, PRIMARY KEY (table_name,column_names));
GRANT SELECT ON erasure_rule, erasure_plain TO nexus_app;

INSERT INTO erasure_rule (position,table_name,key,how,part,condition,change) VALUES
  (1,'attendance_condonation','requested_by','keep','requests','t.institution_id=$1 AND t.requested_by=$2',NULL),
  (2,'attendance_planning_target','actor_id','keep','marks','t.institution_id=$1 AND t.actor_id=$2',NULL),
  (3,'audit_event','actor_id','keep','trace','t.institution_id=$1 AND t.actor_id=$2',NULL),
  (4,'audit_event','subject_id','keep','trace','t.institution_id=$1 AND t.subject_id=$2',NULL),
  (5,'aura_approval','decided_by','keep','trace','t.institution_id=$1 AND t.decided_by=$2',NULL),
  (6,'aura_task','actor_id','keep','trace','t.institution_id=$1 AND t.actor_id=$2',NULL),
  (7,'aura_usage_reservation','actor_id','keep','trace','t.institution_id=$1 AND t.actor_id=$2',NULL),
  (8,'case_record','opened_by','keep','requests','t.institution_id=$1 AND t.opened_by=$2',NULL),
  (9,'challenge_proposal_member','student_id','keep','shared','t.institution_id=$1 AND t.student_id=$2',NULL),
  (10,'class_attendance_mark','student_id','keep','marks','t.institution_id=$1 AND t.student_id=$2',NULL),
  (11,'class_bus_delay_excuse','student_id','keep','marks','t.institution_id=$1 AND t.student_id=$2',NULL),
  (12,'club_achievement','checked_by','keep','shared','t.institution_id=$1 AND t.checked_by=$2',NULL),
  (13,'club_archive_record','reviewed_by','keep','shared','t.institution_id=$1 AND t.reviewed_by=$2',NULL),
  (14,'club_election','approved_by','keep','shared','t.institution_id=$1 AND t.approved_by=$2',NULL),
  (15,'club_election','proposed_by','keep','shared','t.institution_id=$1 AND t.proposed_by=$2',NULL),
  (16,'club_election_ballot','voter_id','keep','shared','t.institution_id=$1 AND t.voter_id=$2',NULL),
  (17,'club_election_candidate','account_id','keep','shared','t.institution_id=$1 AND t.account_id=$2',NULL),
  (18,'club_equipment_custody','handed_over_by','keep','shared','t.institution_id=$1 AND t.handed_over_by=$2',NULL),
  (19,'club_equipment_custody','received_by','keep','shared','t.institution_id=$1 AND t.received_by=$2',NULL),
  (20,'club_event','author_id','keep','shared','t.institution_id=$1 AND t.author_id=$2',NULL),
  (21,'club_finance_request','sent_recorded_by','keep','shared','t.institution_id=$1 AND t.sent_recorded_by=$2',NULL),
  (22,'club_handover','incoming_id','keep','shared','t.institution_id=$1 AND t.incoming_id=$2',NULL),
  (23,'club_member','account_id','keep','shared','t.institution_id=$1 AND t.account_id=$2',NULL),
  (24,'club_project_collaboration','decided_by','keep','shared','t.institution_id=$1 AND t.decided_by=$2',NULL),
  (25,'club_project_milestone','reviewed_by','keep','shared','t.institution_id=$1 AND t.reviewed_by=$2',NULL),
  (26,'club_project_participant','account_id','keep','shared','t.institution_id=$1 AND t.account_id=$2',NULL),
  (27,'club_project_participant','added_by','keep','shared','t.institution_id=$1 AND t.added_by=$2',NULL),
  (28,'club_proposal','founder_id','keep','shared','t.institution_id=$1 AND t.founder_id=$2',NULL),
  (29,'club_registration','verified_by','keep','shared','t.institution_id=$1 AND t.verified_by=$2',NULL),
  (30,'club_research_submission','reviewed_by','keep','shared','t.institution_id=$1 AND t.reviewed_by=$2',NULL),
  (31,'club_task','owner_id','keep','shared','t.institution_id=$1 AND t.owner_id=$2',NULL),
  (32,'club_volunteer_shift','assigned_by','keep','shared','t.institution_id=$1 AND t.assigned_by=$2',NULL),
  (33,'club_volunteer_shift','volunteer_id','keep','shared','t.institution_id=$1 AND t.volunteer_id=$2',NULL),
  (34,'collaboration_participant','student_id','keep','shared','t.institution_id=$1 AND t.student_id=$2',NULL),
  (35,'community_discussion','hidden_by','keep','shared','t.institution_id=$1 AND t.hidden_by=$2',NULL),
  (36,'consent_record','account_id','keep','trace','t.institution_id=$1 AND t.account_id=$2',NULL),
  (37,'course_discussion','hidden_by','keep','shared','t.institution_id=$1 AND t.hidden_by=$2',NULL),
  (38,'cultural_rehearsal','added_by','keep','shared','t.institution_id=$1 AND t.added_by=$2',NULL),
  (39,'cultural_role','added_by','keep','shared','t.institution_id=$1 AND t.added_by=$2',NULL),
  (40,'cultural_role_request','decided_by','keep','shared','t.institution_id=$1 AND t.decided_by=$2',NULL),
  (41,'custody_loan','borrower_id','keep','money','t.institution_id=$1 AND t.borrower_id=$2',NULL),
  (42,'exam_seat','student_id','keep','marks','t.institution_id=$1 AND t.student_id=$2',NULL),
  (43,'fee_record','student_id','keep','money','t.institution_id=$1 AND t.student_id=$2',NULL),
  (44,'fixture_participant','student_id','keep','shared','t.institution_id=$1 AND t.student_id=$2',NULL),
  (45,'graduate_cohort_member','student_id','keep','marks','t.institution_id=$1 AND t.student_id=$2',NULL),
  (46,'incubation_milestone','created_by','keep','shared','t.institution_id=$1 AND t.created_by=$2',NULL),
  (47,'industry_collaboration_share','shared_by','keep','shared','t.institution_id=$1 AND t.shared_by=$2',NULL),
  (48,'innovation_measurement','actor_id','keep','trace','t.institution_id=$1 AND t.actor_id=$2',NULL),
  (49,'ip_inventor','account_id','keep','shared','t.institution_id=$1 AND t.account_id=$2',NULL),
  (50,'ip_inventor','invited_by','keep','shared','t.institution_id=$1 AND t.invited_by=$2',NULL),
  (51,'lab_batch_member','student_id','keep','marks','t.institution_id=$1 AND t.student_id=$2',NULL),
  (52,'lab_experiment_mark','student_id','keep','marks','t.institution_id=$1 AND t.student_id=$2',NULL),
  (53,'lab_induction','student_id','keep','marks','t.institution_id=$1 AND t.student_id=$2',NULL),
  (54,'meeting_action','owner_id','keep','shared','t.institution_id=$1 AND t.owner_id=$2',NULL),
  (55,'meeting_participant','account_id','keep','shared','t.institution_id=$1 AND t.account_id=$2',NULL),
  (56,'project_team','created_by','keep','shared','t.institution_id=$1 AND t.created_by=$2',NULL),
  (57,'ragging_reporter','reporter_id','keep','trace','t.institution_id=$1 AND t.reporter_id=$2',NULL),
  (58,'ragging_undertaking','student_id','keep','trace','t.institution_id=$1 AND t.student_id=$2',NULL),
  (59,'record_access','reader_id','keep','trace','t.institution_id=$1 AND t.reader_id=$2',NULL),
  (60,'record_access','subject_id','keep','trace','t.institution_id=$1 AND t.subject_id=$2',NULL),
  (61,'research_experiment','created_by','keep','shared','t.institution_id=$1 AND t.created_by=$2',NULL),
  (62,'research_experiment','locked_by','keep','shared','t.institution_id=$1 AND t.locked_by=$2',NULL),
  (63,'research_team_member','student_id','keep','shared','t.institution_id=$1 AND t.student_id=$2',NULL),
  (64,'see_eligibility_entry','student_id','keep','marks','t.institution_id=$1 AND t.student_id=$2',NULL),
  (65,'sport_traveller','student_id','keep','shared','t.institution_id=$1 AND t.student_id=$2',NULL),
  (66,'startup_idea_member','invited_by','keep','shared','t.institution_id=$1 AND t.invited_by=$2',NULL),
  (67,'student_points_target','student_id','keep','marks','t.institution_id=$1 AND t.student_id=$2',NULL),
  (68,'study_group','created_by','keep','shared','t.institution_id=$1 AND t.created_by=$2',NULL),
  (69,'team_member','student_id','keep','shared','t.institution_id=$1 AND t.student_id=$2',NULL),
  (70,'team_milestone','created_by','keep','shared','t.institution_id=$1 AND t.created_by=$2',NULL),
  (71,'team_player','student_id','keep','shared','t.institution_id=$1 AND t.student_id=$2',NULL),
  (72,'training_invitation','member_id','keep','shared','t.institution_id=$1 AND t.member_id=$2',NULL),
  (73,'transport_boarding','student_id','keep','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (74,'transport_disruption_receipt','student_id','keep','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (75,'transport_fee_status','student_id','keep','money','t.institution_id=$1 AND t.student_id=$2',NULL),
  (76,'transport_lost_item','closed_by','keep','shared','t.institution_id=$1 AND t.closed_by=$2',NULL),
  (77,'transport_pass','student_id','keep','money','t.institution_id=$1 AND t.student_id=$2',NULL),
  (78,'transport_sos','student_id','keep','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (79,'transport_trip_conductor','conductor_id','keep','shared','t.institution_id=$1 AND t.conductor_id=$2',NULL),
  (80,'transport_trip_rider','student_id','keep','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (81,'alumni_record','contact_email','blank','contact','t.institution_id=$1 AND lower(t.contact_email)=$3','name=''Removed'',areas=''Removed'',contact_email=NULL,consent_share_email=false'),
  (82,'attendance_condonation','student_id','blank','requests','t.institution_id=$1 AND t.student_id=$2','reason=''Removed'',hod_reason=CASE WHEN t.hod_reason IS NOT NULL THEN ''Removed'' END,decision_reason=CASE WHEN t.decision_reason IS NOT NULL THEN ''Removed'' END'),
  (83,'attendance_correction','student_id','blank','requests','t.institution_id=$1 AND t.student_id=$2','reason=''Removed'',decision_reason=CASE WHEN t.decision_reason IS NOT NULL THEN ''Removed'' END'),
  (84,'attendance_exception','student_id','blank','requests','t.institution_id=$1 AND t.student_id=$2','reason=''Removed'',decision_reason=CASE WHEN t.decision_reason IS NOT NULL THEN ''Removed'' END'),
  (85,'aura_agent_run','actor_id','blank','alerts','t.institution_id=$1 AND t.actor_id=$2','result_message=CASE WHEN t.result_message IS NOT NULL THEN ''Removed'' END,result_href=NULL'),
  (86,'aura_ask_run','actor_id','blank','alerts','t.institution_id=$1 AND t.actor_id=$2','question=''Removed'''),
  (87,'aura_request','actor_id','blank','alerts','t.institution_id=$1 AND t.actor_id=$2','message=''Removed'''),
  (88,'aura_tutor_usage','actor_id','blank','alerts','t.institution_id=$1 AND t.actor_id=$2','topic=''Removed'''),
  (89,'case_note','case','blank','requests','t.institution_id=$1 AND t.case_id IN (SELECT x.id FROM case_record x WHERE x.institution_id=$1 AND (x.subject_id=$2 OR x.opened_by=$2))','body=''Removed'''),
  (90,'case_record','subject_id','blank','requests','t.institution_id=$1 AND (t.subject_id=$2 OR t.opened_by=$2)','title=''Removed'',body=''Removed'',outcome=CASE WHEN t.outcome IS NOT NULL THEN ''Removed'' END'),
  (91,'certificate','student_id','blank','requests','t.institution_id=$1 AND t.student_id=$2','body=''Removed'',revoke_reason=CASE WHEN t.revoke_reason IS NOT NULL THEN ''Removed'' END,sources=''[]''::jsonb'),
  (92,'challenge_proposal','lead_id','blank','clubs','t.institution_id=$1 AND t.lead_id=$2','summary=''Removed'',decision_note=CASE WHEN t.decision_note IS NOT NULL THEN ''Removed'' END'),
  (93,'class_bus_delay_decision','student_id','blank','requests','t.institution_id=$1 AND t.student_id=$2','reason=''Removed'''),
  (94,'club_archive_record','submitted_by','blank','clubs','t.institution_id=$1 AND t.submitted_by=$2','reference=''Removed'',summary=''Removed'',title=''Removed'''),
  (95,'club_department_reply','author_id','blank','clubs','t.institution_id=$1 AND t.author_id=$2','body=''Removed'''),
  (96,'club_equipment_custody','recipient_id','blank','clubs','t.institution_id=$1 AND t.recipient_id=$2','checkout_note=''Removed'',return_note=CASE WHEN t.return_note IS NOT NULL THEN ''Removed'' END'),
  (97,'club_event_feedback','account_id','blank','clubs','t.institution_id=$1 AND t.account_id=$2','comment=''Removed'''),
  (98,'club_event_material','created_by','blank','clubs','t.institution_id=$1 AND t.created_by=$2','promotion=''Removed'',running_order=''Removed'''),
  (99,'club_event_material','reviewed_by','blank','clubs','t.institution_id=$1 AND t.reviewed_by=$2','decision_note=CASE WHEN t.decision_note IS NOT NULL THEN ''Removed'' END'),
  (100,'club_event_outcome','published_by','blank','clubs','t.institution_id=$1 AND t.published_by=$2','summary=''Removed'''),
  (101,'club_expenditure_evidence','recorded_by','blank','clubs','t.institution_id=$1 AND t.recorded_by=$2','office_reference=''Removed'',summary=''Removed'''),
  (102,'club_finance_request','submitted_by','blank','clubs','t.institution_id=$1 AND t.submitted_by=$2','justification=''Removed'',sponsor_message=CASE WHEN t.sponsor_message IS NOT NULL THEN ''Removed'' END,reason=CASE WHEN t.reason IS NOT NULL THEN ''Removed'' END'),
  (103,'club_governance_record','founding_lead_id','blank','clubs','t.institution_id=$1 AND t.founding_lead_id=$2','review_note=CASE WHEN t.review_note IS NOT NULL THEN ''Removed'' END'),
  (104,'club_grant','account_id','blank','clubs','t.institution_id=$1 AND t.account_id=$2 AND t.ended_at IS NULL','ended_at=clock_timestamp()'),
  (105,'club_handover','outgoing_id','blank','clubs','t.institution_id=$1 AND t.outgoing_id=$2','notes=''Removed'''),
  (106,'club_meeting','created_by','blank','clubs','t.institution_id=$1 AND t.created_by=$2','agenda=''Removed'''),
  (107,'club_meeting','minutes_by','blank','clubs','t.institution_id=$1 AND t.minutes_by=$2','minutes=CASE WHEN t.minutes IS NOT NULL THEN ''Removed'' END'),
  (108,'club_notice','author_id','blank','clubs','t.institution_id=$1 AND t.author_id=$2','body=''Removed'''),
  (109,'club_project','created_by','blank','clubs','t.institution_id=$1 AND t.created_by=$2','purpose=''Removed'''),
  (110,'club_project_collaboration','offered_by','blank','clubs','t.institution_id=$1 AND t.offered_by=$2','responsibility=''Removed'''),
  (111,'club_registration','account_id','blank','clubs','t.institution_id=$1 AND t.account_id=$2','evidence=CASE WHEN t.evidence IS NOT NULL THEN ''Removed'' END'),
  (112,'club_research_submission','submitted_by','blank','clubs','t.institution_id=$1 AND t.submitted_by=$2','manuscript=''Removed'',review=CASE WHEN t.review IS NOT NULL THEN ''Removed'' END'),
  (113,'club_task','created_by','blank','clubs','t.institution_id=$1 AND t.created_by=$2','decision=''Removed'''),
  (114,'community_discussion','author_id','blank','clubs','t.institution_id=$1 AND t.author_id=$2','body=''Removed'',title=CASE WHEN t.title IS NOT NULL THEN ''Removed'' END,hidden_reason=CASE WHEN t.hidden_reason IS NOT NULL THEN ''Removed'' END'),
  (115,'course_discussion','author_id','blank','clubs','t.institution_id=$1 AND t.author_id=$2','body=''Removed'',title=CASE WHEN t.title IS NOT NULL THEN ''Removed'' END,hidden_reason=CASE WHEN t.hidden_reason IS NOT NULL THEN ''Removed'' END'),
  (116,'criterion_score','submission','blank','work','t.institution_id=$1 AND t.submission_id IN (SELECT x.id FROM submission x WHERE x.institution_id=$1 AND x.student_id=$2)','comment=''Removed'''),
  (117,'cultural_production','recorded_by','blank','clubs','t.institution_id=$1 AND t.recorded_by=$2','summary=''Removed'''),
  (118,'cultural_role_request','student_id','blank','clubs','t.institution_id=$1 AND t.student_id=$2','note=CASE WHEN t.note IS NOT NULL THEN ''Removed'' END,reason=CASE WHEN t.reason IS NOT NULL THEN ''Removed'' END'),
  (119,'deletion_request','account_id','blank','requests','t.institution_id=$1 AND t.account_id=$2','details=CASE WHEN t.details IS NOT NULL THEN ''Removed'' END,answer=CASE WHEN t.answer IS NOT NULL THEN ''Removed'' END'),
  (120,'discussion_report','reporter_id','blank','clubs','t.institution_id=$1 AND t.reporter_id=$2','reason=''Removed'',resolution_note=CASE WHEN t.resolution_note IS NOT NULL THEN ''Removed'' END'),
  (121,'equipment_request','requester_id','blank','requests','t.institution_id=$1 AND t.requester_id=$2','purpose=''Removed'',reason=CASE WHEN t.reason IS NOT NULL THEN ''Removed'' END,endorse_reason=CASE WHEN t.endorse_reason IS NOT NULL THEN ''Removed'' END'),
  (122,'exam_registration','student_id','blank','marks','t.institution_id=$1 AND t.student_id=$2','note=CASE WHEN t.note IS NOT NULL THEN ''Removed'' END'),
  (123,'exam_room_record','student_id','blank','marks','t.institution_id=$1 AND t.student_id=$2','note=CASE WHEN t.note IS NOT NULL THEN ''Removed'' END'),
  (124,'facility_booking','requester_id','blank','requests','t.institution_id=$1 AND t.requester_id=$2','purpose=''Removed'',reason=CASE WHEN t.reason IS NOT NULL THEN ''Removed'' END,endorse_reason=CASE WHEN t.endorse_reason IS NOT NULL THEN ''Removed'' END'),
  (125,'fee_import_line','student_id','blank','money','t.institution_id=$1 AND t.student_id=$2','resolution_reason=CASE WHEN t.resolution_reason IS NOT NULL THEN ''Removed'' END'),
  (126,'fee_record','decision_reason','blank','money','t.institution_id=$1 AND t.student_id=$2 AND t.decision_reason IS NOT NULL','decision_reason=CASE WHEN t.decision_reason IS NOT NULL THEN ''Removed'' END'),
  (127,'grade','submission','blank','work','t.institution_id=$1 AND t.submission_id IN (SELECT x.id FROM submission x WHERE x.institution_id=$1 AND x.student_id=$2)','feedback=''Removed'',reason=CASE WHEN t.reason IS NOT NULL THEN ''Removed'' END'),
  (128,'graduate_outcome','student_id','blank','marks','t.institution_id=$1 AND t.student_id=$2','evidence=''Removed'''),
  (129,'incubation_application','submitted_by','blank','clubs','t.institution_id=$1 AND t.submitted_by=$2','pitch=''Removed'',decision_reason=CASE WHEN t.decision_reason IS NOT NULL THEN ''Removed'' END'),
  (130,'incubation_event','actor_id','blank','clubs','t.institution_id=$1 AND t.actor_id=$2','reason=CASE WHEN t.reason IS NOT NULL THEN ''Removed'' END'),
  (131,'incubation_milestone','evidence_by','blank','clubs','t.institution_id=$1 AND t.evidence_by=$2','evidence=CASE WHEN t.evidence IS NOT NULL THEN ''Removed'' END,review_note=CASE WHEN t.review_note IS NOT NULL THEN ''Removed'' END'),
  (132,'industry_collaboration_share','student_id','blank','clubs','t.institution_id=$1 AND t.student_id=$2','summary=''Removed'''),
  (133,'internal_mark','student_id','blank','marks','t.institution_id=$1 AND t.student_id=$2','reason=CASE WHEN t.reason IS NOT NULL THEN ''Removed'' END'),
  (134,'ip_disclosure','filed_by','blank','clubs','t.institution_id=$1 AND t.filed_by=$2','description=''Removed'',assessment=CASE WHEN t.assessment IS NOT NULL THEN ''Removed'' END,funding_source=CASE WHEN t.funding_source IS NOT NULL THEN ''Removed'' END,publication_note=CASE WHEN t.publication_note IS NOT NULL THEN ''Removed'' END'),
  (135,'meeting','organizer_id','blank','clubs','t.institution_id=$1 AND t.organizer_id=$2','agenda=''Removed'',minutes=CASE WHEN t.minutes IS NOT NULL THEN ''Removed'' END'),
  (136,'membership','account_id','blank','contact','t.institution_id=$1 AND t.account_id=$2 AND t.ended_at IS NULL','ended_at=clock_timestamp()'),
  (137,'mentor_assignment','student_id','blank','care','t.institution_id=$1 AND t.student_id=$2 AND t.ended_at IS NULL','ended_at=clock_timestamp()'),
  (138,'mentoring_record','assignment','blank','care','t.institution_id=$1 AND t.assignment_id IN (SELECT x.id FROM mentor_assignment x WHERE x.institution_id=$1 AND x.student_id=$2)','body=''Removed'''),
  (139,'milestone_evidence','submitted_by','blank','clubs','t.institution_id=$1 AND t.submitted_by=$2','body=''Removed'',review_note=CASE WHEN t.review_note IS NOT NULL THEN ''Removed'' END'),
  (140,'parent_teacher_outcome','student_id','blank','care','t.institution_id=$1 AND t.student_id=$2','note=CASE WHEN t.note IS NOT NULL THEN ''Removed'' END'),
  (141,'person_detail','account_id','blank','contact','t.institution_id=$1 AND t.account_id=$2','phone=NULL'),
  (142,'person_detail_change','account_id','blank','contact','t.institution_id=$1 AND t.account_id=$2 AND t.field<>''usn''','old_value=CASE WHEN t.old_value IS NOT NULL THEN ''Removed'' END,new_value=CASE WHEN t.new_value IS NOT NULL THEN ''Removed'' END,reason=''Removed'''),
  (143,'person_detail_change','usn','blank','contact','t.institution_id=$1 AND t.account_id=$2 AND t.field=''usn''','reason=''Removed'''),
  (144,'proctor_meeting','assignment','blank','care','t.institution_id=$1 AND t.assignment_id IN (SELECT x.id FROM mentor_assignment x WHERE x.institution_id=$1 AND x.student_id=$2)','agreed_action=''Removed'',topic=''Removed'''),
  (145,'proctor_summary','assignment','blank','care','t.institution_id=$1 AND t.assignment_id IN (SELECT x.id FROM mentor_assignment x WHERE x.institution_id=$1 AND x.student_id=$2)','summary=''Removed'''),
  (146,'ragging_note','report','blank','requests','t.institution_id=$1 AND t.report_id IN (SELECT x.report_id FROM ragging_reporter x WHERE x.institution_id=$1 AND x.reporter_id=$2)','body=''Removed'''),
  (147,'ragging_report','named_reporter_id','blank','requests','t.institution_id=$1 AND t.id IN (SELECT x.report_id FROM ragging_reporter x WHERE x.institution_id=$1 AND x.reporter_id=$2)','what_happened=''Removed'',where_when=CASE WHEN t.where_when IS NOT NULL THEN ''Removed'' END,outcome=CASE WHEN t.outcome IS NOT NULL THEN ''Removed'' END,named_reporter_id=NULL,anonymous=true'),
  (148,'research_contribution','student_id','blank','clubs','t.institution_id=$1 AND t.student_id=$2','description=''Removed'',title=''Removed'',review_note=CASE WHEN t.review_note IS NOT NULL THEN ''Removed'' END,file_bytes=NULL,file_name=NULL,file_mime=NULL'),
  (149,'research_experiment_revision','author_id','blank','clubs','t.institution_id=$1 AND t.author_id=$2','change_note=CASE WHEN t.change_note IS NOT NULL THEN ''Removed'' END,evidence=''Removed'',materials=''Removed'',method=''Removed'',observations=''Removed'''),
  (150,'research_output','submitted_by','blank','clubs','t.institution_id=$1 AND t.submitted_by=$2','summary=''Removed'',review_note=CASE WHEN t.review_note IS NOT NULL THEN ''Removed'' END,file_bytes=NULL,file_name=NULL,file_mime=NULL'),
  (151,'research_reference','added_by','blank','clubs','t.institution_id=$1 AND t.added_by=$2','citation=''Removed'',link=NULL'),
  (152,'resource_booking','requested_by','blank','requests','t.institution_id=$1 AND t.requested_by=$2','reason=CASE WHEN t.reason IS NOT NULL THEN ''Removed'' END'),
  (153,'roster','account_id','blank','contact','t.institution_id=$1 AND t.account_id=$2 AND t.ended_at IS NULL','ended_at=clock_timestamp()'),
  (154,'roster_import','rows','blank','contact','t.institution_id=$1 AND strpos(lower(t.rows::text),$3)>0','rows=''[]''::jsonb'),
  (155,'scholarship_application','student_id','blank','requests','t.institution_id=$1 AND t.student_id=$2','statement=''Removed'',decision_reason=CASE WHEN t.decision_reason IS NOT NULL THEN ''Removed'' END,route_note=CASE WHEN t.route_note IS NOT NULL THEN ''Removed'' END'),
  (156,'semester_move_student','student_id','blank','marks','t.institution_id=$1 AND t.student_id=$2','note=CASE WHEN t.note IS NOT NULL THEN ''Removed'' END'),
  (157,'service_contribution','student_id','blank','clubs','t.institution_id=$1 AND t.student_id=$2','summary=''Removed'',review_note=CASE WHEN t.review_note IS NOT NULL THEN ''Removed'' END'),
  (158,'service_request','guardian_link','blank','care','t.institution_id=$1 AND t.guardian_link_id IN (SELECT x.id FROM guardian_link x WHERE x.institution_id=$1 AND x.student_id=$2)','guardian_link_id=NULL'),
  (159,'service_request','student_id','blank','requests','t.institution_id=$1 AND t.student_id=$2','description=''Removed'',outcome=CASE WHEN t.outcome IS NOT NULL THEN ''Removed'' END'),
  (160,'signup_request','account_id','blank','contact','t.institution_id=$1 AND t.account_id=$2','name=''Removed'',reason=CASE WHEN t.reason IS NOT NULL THEN ''Removed'' END,phone=NULL,details_before=NULL'),
  (161,'startup_idea','owner_id','blank','clubs','t.institution_id=$1 AND t.owner_id=$2','summary=''Removed'',funding_note=CASE WHEN t.funding_note IS NOT NULL THEN ''Removed'' END,resources_note=CASE WHEN t.resources_note IS NOT NULL THEN ''Removed'' END'),
  (162,'startup_idea_member','account_id','blank','clubs','t.institution_id=$1 AND t.account_id=$2','contribution=CASE WHEN t.contribution IS NOT NULL THEN ''Removed'' END'),
  (163,'student_admission','email','blank','contact','t.institution_id=$1 AND lower(t.email)=$3','email=$6,revoked_at=coalesce(t.revoked_at,clock_timestamp())'),
  (164,'student_record_entry','student_id','blank','work','t.institution_id=$1 AND t.student_id=$2','title=''Removed'',organisation=CASE WHEN t.organisation IS NOT NULL THEN ''Removed'' END,details=CASE WHEN t.details IS NOT NULL THEN ''Removed'' END,guide=CASE WHEN t.guide IS NOT NULL THEN ''Removed'' END,decision_note=CASE WHEN t.decision_note IS NOT NULL THEN ''Removed'' END,proof_bytes=NULL,proof_mime=NULL,proof_filename=NULL'),
  (165,'student_representative','student_id','blank','requests','t.institution_id=$1 AND t.student_id=$2','end_reason=CASE WHEN t.end_reason IS NOT NULL THEN ''Removed'' END,position=''Removed'',reason=''Removed'''),
  (166,'submission','student_id','blank','work','t.institution_id=$1 AND t.student_id=$2','body=CASE WHEN t.body IS NOT NULL THEN ''Removed'' END'),
  (167,'team_announcement','author_id','blank','clubs','t.institution_id=$1 AND t.author_id=$2','body=''Removed'''),
  (168,'team_player','reason','blank','clubs','t.institution_id=$1 AND t.student_id=$2 AND t.reason IS NOT NULL','reason=CASE WHEN t.reason IS NOT NULL THEN ''Removed'' END'),
  (169,'transport_bus','import_notes','blank','bus','t.institution_id=$1 AND length($5)>3 AND strpos(lower(array_to_string(t.import_notes,'' '')),lower($5))>0','import_notes=''{}'''),
  (170,'transport_lost_item','opened_by','blank','bus','t.institution_id=$1 AND t.opened_by=$2','details=''Removed'''),
  (171,'account_expiry','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (172,'account_preference','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (173,'account_suspension','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (174,'alumni_request','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (175,'application_material','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (176,'attachment','submission','delete','work','t.institution_id=$1 AND t.submission_id IN (SELECT x.id FROM submission x WHERE x.institution_id=$1 AND x.student_id=$2)',NULL),
  (177,'attendance_shortage_state','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (178,'calendar_feed','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (179,'career_skill_evidence','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (180,'career_skill_target','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (181,'case_evidence','case','delete','requests','t.institution_id=$1 AND (t.uploaded_by=$2 OR t.case_id IN (SELECT x.id FROM case_record x WHERE x.institution_id=$1 AND (x.subject_id=$2 OR x.opened_by=$2)))',NULL),
  (182,'case_support','account_id','delete','requests','t.institution_id=$1 AND t.account_id=$2',NULL),
  (183,'channel_delivery','recipient_id','delete','alerts','t.institution_id=$1 AND t.recipient_id=$2',NULL),
  (184,'club_achievement','account_id','delete','clubs','t.institution_id=$1 AND t.account_id=$2',NULL),
  (185,'club_affiliate_member','account_id','delete','clubs','t.institution_id=$1 AND t.account_id=$2',NULL),
  (186,'club_community_affiliation','account_id','delete','clubs','t.institution_id=$1 AND t.account_id=$2',NULL),
  (187,'club_founder_invite','account_id','delete','clubs','t.institution_id=$1 AND t.account_id=$2',NULL),
  (188,'club_waitlist','account_id','delete','clubs','t.institution_id=$1 AND t.account_id=$2',NULL),
  (189,'concept_goal','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (190,'concept_link','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (191,'concept_source','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (192,'exam_easy_seat','student_id','delete','requests','t.institution_id=$1 AND t.student_id=$2',NULL),
  (193,'flashcard','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (194,'focus_session','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (195,'form_send','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (196,'guardian_grant','link','delete','care','t.institution_id=$1 AND t.link_id IN (SELECT x.id FROM guardian_link x WHERE x.institution_id=$1 AND x.student_id=$2)',NULL),
  (197,'guardian_meeting','link','delete','care','t.institution_id=$1 AND t.link_id IN (SELECT x.id FROM guardian_link x WHERE x.institution_id=$1 AND x.student_id=$2)',NULL),
  (198,'guardian_message','link','delete','care','t.institution_id=$1 AND t.link_id IN (SELECT x.id FROM guardian_link x WHERE x.institution_id=$1 AND x.student_id=$2)',NULL),
  (199,'guide_first_steps','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (200,'guide_phone_walkthrough','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (201,'guide_walkthrough','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (202,'guided_response','attempt','delete','study','t.institution_id=$1 AND t.attempt_id IN (SELECT x.id FROM guided_attempt x WHERE x.institution_id=$1 AND x.student_id=$2)',NULL),
  (203,'import_reconciliation_row','account_id','delete','contact','t.institution_id=$1 AND t.account_id=$2',NULL),
  (204,'import_reconciliation_row','outside_email','delete','contact','t.institution_id=$1 AND lower(t.outside_email)=$3',NULL),
  (205,'innovation_participation','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (206,'knowledge_tag','reference','delete','study','t.institution_id=$1 AND t.reference_id IN (SELECT x.id FROM knowledge_reference x WHERE x.institution_id=$1 AND x.student_id=$2)',NULL),
  (207,'learning_bookmark','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (208,'learning_credential','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (209,'learning_recovery_item','recovery','delete','study','t.institution_id=$1 AND t.recovery_id IN (SELECT x.id FROM learning_recovery x WHERE x.institution_id=$1 AND x.student_id=$2)',NULL),
  (210,'learning_reflection','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (211,'library_hold','member_id','delete','alerts','t.institution_id=$1 AND t.member_id=$2',NULL),
  (212,'literature_index_search','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (213,'mentor_contact_request','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (214,'mentorship_request','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (215,'notification','recipient_id','delete','alerts','t.institution_id=$1 AND t.recipient_id=$2',NULL),
  (216,'notification','title','delete','alerts','t.institution_id=$1 AND length($5)>3 AND strpos(lower(t.title),lower($5))>0',NULL),
  (217,'opportunity_application','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (218,'portfolio_item','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (219,'push_message','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (220,'push_message','body','delete','alerts','t.institution_id=$1 AND length($5)>3 AND strpos(lower(t.title||'' ''||t.body),lower($5))>0',NULL),
  (221,'push_subscription','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (222,'recommendation_correction','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (223,'record_name','account_id','delete','contact','t.institution_id=$1 AND t.account_id=$2',NULL),
  (224,'research_team_invitation','student_id','delete','clubs','t.institution_id=$1 AND t.student_id=$2',NULL),
  (225,'research_team_opt_in','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (226,'resume_draft','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (227,'resume_review','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (228,'search_recent','account_id','delete','alerts','t.institution_id=$1 AND t.account_id=$2',NULL),
  (229,'skill_passport_item','passport','delete','study','t.institution_id=$1 AND t.passport_id IN (SELECT x.id FROM skill_passport x WHERE x.institution_id=$1 AND x.student_id=$2)',NULL),
  (230,'skill_passport_verification','passport','delete','study','t.institution_id=$1 AND t.passport_id IN (SELECT x.id FROM skill_passport x WHERE x.institution_id=$1 AND x.student_id=$2)',NULL),
  (231,'sport_player_profile','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (232,'sport_profile_result','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (233,'staff_join_request','account_id','delete','contact','t.institution_id=$1 AND t.account_id=$2',NULL),
  (234,'student_profile','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (235,'student_result_entry','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (236,'study_block','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (237,'study_group_member','student_id','delete','clubs','t.institution_id=$1 AND t.student_id=$2',NULL),
  (238,'transport_accident_response','student_id','delete','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (239,'transport_backup_consent','student_id','delete','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (240,'transport_backup_fix','student_id','delete','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (241,'transport_bus_change','account_id','delete','bus','t.institution_id=$1 AND t.account_id=$2',NULL),
  (242,'transport_bus_change','rider','delete','bus','t.institution_id=$1 AND t.rider_id IN (SELECT x.id FROM transport_bus_rider x WHERE x.institution_id=$1 AND x.account_id=$2)',NULL),
  (243,'transport_bus_countdown','account_id','delete','bus','t.institution_id=$1 AND t.account_id=$2',NULL),
  (244,'transport_bus_countdown','rider_id','delete','bus','t.institution_id=$1 AND t.rider_id=$2',NULL),
  (245,'transport_choice','student_id','delete','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (246,'transport_eta_feedback','student_id','delete','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (247,'transport_pickup_alert','student_id','delete','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (248,'transport_rider_preference','student_id','delete','bus','t.institution_id=$1 AND t.student_id=$2',NULL),
  (249,'transport_stop_place_tap','account_id','delete','bus','t.institution_id=$1 AND t.account_id=$2',NULL),
  (250,'transport_stop_removal','account_id','delete','bus','t.institution_id=$1 AND t.account_id=$2',NULL),
  (251,'tutor_question','account_id','delete','study','t.institution_id=$1 AND t.account_id=$2',NULL),
  (252,'concept','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (253,'guardian_link','student_id','delete','care','t.institution_id=$1 AND t.student_id=$2',NULL),
  (254,'guided_attempt','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (255,'knowledge_reference','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (256,'learning_goal','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (257,'learning_recovery','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (258,'name_correction','account_id','delete','contact','t.institution_id=$1 AND t.account_id=$2',NULL),
  (259,'quiz_attempt','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (260,'skill_passport','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (261,'transport_bus_rider','account_id','delete','bus','t.institution_id=$1 AND t.account_id=$2',NULL),
  (262,'knowledge_collection','student_id','delete','study','t.institution_id=$1 AND t.student_id=$2',NULL),
  (263,'account','userId','account','contact','t."userId"=$2',NULL),
  (264,'dev_mailbox','to_email','account','contact','lower(t.to_email)=$3',NULL),
  (265,'dev_sms','to_phone','account','contact','t.to_phone=$4',NULL),
  (266,'session','userId','account','contact','t."userId"=$2',NULL),
  (267,'sign_in_code_request','email','account','contact','lower(t.email)=$3',NULL),
  (268,'sign_in_failure','email','account','contact','lower(t.email)=$3',NULL),
  (269,'sign_in_lock','email','account','contact','lower(t.email)=$3',NULL),
  (270,'twoFactor','userId','account','contact','t."userId"=$2',NULL),
  (271,'verification','identifier','account','contact','lower(t.identifier)=$3',NULL),
  (272,'user','id','account','contact','t.id=$2','name=''Deleted person'',email=$6,image=NULL,"emailVerified"=false');
-- A post, a decision or a record that only staff make. A person found here is not erased by the tool: their work belongs to other people's records.
INSERT INTO erasure_rule (table_name,key,how)
  SELECT x.table_name,k,'staff' FROM (VALUES
  ('account_expiry','set_by'),
  ('account_suspension','lifted_by suspended_by'),
  ('accreditation_criterion','decided_by proposed_by retired_by'),
  ('accreditation_evidence','decided_by submitted_by'),
  ('adoption_decision','decided_by owner_id'),
  ('allocation_proposal','decided_by faculty_id proposed_by'),
  ('alumni_offer','approved_by created_by'),
  ('alumni_record','created_by'),
  ('alumni_request','decided_by'),
  ('approval_rule','delegate_id granted_by revoked_by'),
  ('assessment_concept','recorded_by'),
  ('assessment_outcome','tagged_by'),
  ('assignment','author_id'),
  ('attendance_condonation','decided_by hod_by'),
  ('attendance_correction','decided_by'),
  ('attendance_exception','decided_by'),
  ('attendance_mentor_digest','mentor_id'),
  ('attendance_minimum','actor_id'),
  ('aura_agent_setting','changed_by'),
  ('aura_agent_setting_change','changed_by'),
  ('aura_evaluation_run','run_by'),
  ('aura_provider_statement','imported_by reconciled_by'),
  ('aura_reconciliation_item','reviewed_by'),
  ('aura_spend_cap','set_by'),
  ('automation_effort_sample','recorded_by'),
  ('automation_setting','changed_by'),
  ('bank_question','owner_id'),
  ('budget','decided_by drafted_by submitted_by'),
  ('budget_commitment','linked_by'),
  ('budget_expenditure','recorded_by voided_by'),
  ('calendar_entry','created_by'),
  ('career_skill_map','mapped_by'),
  ('case_evidence','uploaded_by'),
  ('case_note','author_id'),
  ('case_record','assigned_to'),
  ('catalog_name_change','changed_by'),
  ('catalog_retirement','changed_by'),
  ('certificate','drafted_by issued_by'),
  ('challenge_proposal','decided_by'),
  ('channel_setting','changed_by'),
  ('cie_plan','decided_by proposed_by'),
  ('class_attendance_revision','actor_id'),
  ('class_bus_delay_decision','decided_by'),
  ('class_change_proposal','decided_by faculty_id'),
  ('class_change_request','decided_by requested_by'),
  ('class_delivery','recorded_by'),
  ('class_room_change','actor_id'),
  ('class_session','created_by faculty_id'),
  ('class_substitution','assigned_by ended_by substitute_id'),
  ('club_affiliate_community','opened_by'),
  ('club_community_affiliation','verified_by'),
  ('club_department','coordinator_id coordinator_named_by linked_by'),
  ('club_department_note','author_id'),
  ('club_event_endorsement','decided_by'),
  ('club_finance_request','reviewed_by'),
  ('club_governance_record','reviewer_id'),
  ('club_recognition_policy','created_by'),
  ('cohort_indicator_set','decided_by proposed_by'),
  ('collaboration_participant','invited_by'),
  ('collaboration_share','collaborator_id decided_by owner_id'),
  ('concept_note','author_id'),
  ('course_concept','created_by decided_by retired_by'),
  ('course_file_signoff','signed_by'),
  ('course_outcome','decided_by proposed_by'),
  ('course_plan','decided_by submitted_by'),
  ('course_resource','created_by'),
  ('course_resource_version','uploaded_by'),
  ('credential_check','checked_by'),
  ('custody_loan','issued_by received_by'),
  ('delegated_decision','decided_by'),
  ('delegation','delegate_id granted_by revoked_by'),
  ('deletion_request','answered_by'),
  ('development_plan','faculty_id nominated_by'),
  ('development_record','decided_by faculty_id'),
  ('discussion_report','resolved_by'),
  ('equipment_lifecycle_change','decided_by requested_by'),
  ('equipment_maintenance','completed_by scheduled_by'),
  ('equipment_move','moved_by'),
  ('equipment_request','decided_by endorsed_by supervisor_id'),
  ('exam_duty_request','decided_by requested_by swap_with'),
  ('exam_easy_seat','marked_by'),
  ('exam_registration','updated_by'),
  ('exam_room_record','recorded_by'),
  ('exam_seating_invigilator','account_id'),
  ('exam_seating_plan','created_by prepared_by published_by withdrawn_by'),
  ('exam_sitting','created_by invigilator_id'),
  ('facility_booking','decided_by endorsed_by supervisor_id'),
  ('faculty_group','owner_id'),
  ('faculty_group_attachment','uploaded_by'),
  ('faculty_group_draft','author_id'),
  ('faculty_group_member','account_id invited_by'),
  ('faculty_group_post','author_id'),
  ('faculty_group_release','released_by'),
  ('faculty_group_review','reviewer_id'),
  ('fee_import','imported_by'),
  ('fee_import_line','resolved_by'),
  ('fee_record','decided_by recorded_by'),
  ('fee_review_rehearsal','submitted_by'),
  ('fee_review_rehearsal_approval','approved_by'),
  ('finance_invoice','recorded_by'),
  ('finance_invoice_step','actor_id'),
  ('fixture_participant','verified_by'),
  ('graduate_cohort_member','added_by'),
  ('graduate_outcome','retracted_by verified_by'),
  ('grant_application','applicant_id'),
  ('grant_call','created_by'),
  ('grant_step','actor_id'),
  ('guardian_grant','granted_by revoked_by'),
  ('guardian_link','created_by ended_by guardian_id identity_checked_by'),
  ('guardian_meeting','faculty_id requested_by'),
  ('guardian_message','author_id faculty_id'),
  ('guardian_policy_decision','recorded_by'),
  ('guided_set','author_id'),
  ('import_reconciliation','run_by'),
  ('improvement_action','created_by owner_id'),
  ('improvement_milestone','created_by done_by'),
  ('improvement_plan','decided_by drafted_by submitted_by'),
  ('improvement_update','author_id'),
  ('incident_response_policy','approved_by proposed_by'),
  ('incubation_application','decided_by'),
  ('incubation_milestone','reviewed_by'),
  ('industry_challenge','created_by published_by'),
  ('industry_collaboration','decided_by proposed_by'),
  ('industry_partner','created_by'),
  ('innovation_decision','decided_by'),
  ('institution_logo','uploaded_by'),
  ('institution_profile','updated_by'),
  ('internal_assessment','created_by published_by'),
  ('internal_mark','recorded_by'),
  ('ip_disclosure','decided_by'),
  ('lab_allocation','requested_by'),
  ('lab_batch','created_by'),
  ('lab_batch_member','assigned_by'),
  ('lab_equipment','assigned_by'),
  ('lab_experiment','created_by'),
  ('lab_experiment_mark','recorded_by'),
  ('lab_induction','recorded_by'),
  ('lab_maintenance','closed_by recorded_by'),
  ('lab_record_scheme','updated_by'),
  ('learning_credential','reviewed_by'),
  ('library_copy_out','restored_by'),
  ('library_hold','released_by'),
  ('library_import','decided_by uploaded_by'),
  ('library_item','created_by'),
  ('mentor_assignment','assigned_by mentor_id'),
  ('mentor_contact_request','faculty_id'),
  ('mentor_listing','faculty_id'),
  ('mentoring_record','created_by'),
  ('mentorship_request','decided_by mentor_id'),
  ('milestone_evidence','reviewed_by'),
  ('name_correction','decided_by requested_by'),
  ('notice','author_id'),
  ('notice_file','uploaded_by'),
  ('offering','retired_by'),
  ('office_directory_entry','created_by withdrawn_by'),
  ('opportunity_application','decided_by'),
  ('opportunity_listing','verified_by withdrawn_by'),
  ('parent_teacher_meeting','cancelled_by scheduled_by'),
  ('parent_teacher_outcome','recorded_by'),
  ('partnership_agreement','decided_by recorded_by'),
  ('partnership_document','uploaded_by'),
  ('partnership_responsibility','assigned_by owner_id'),
  ('person_detail_change','changed_by'),
  ('placement_drive_employer','linked_by'),
  ('placement_employer','created_by'),
  ('policy','created_by'),
  ('policy_version','decided_by drafted_by'),
  ('practice_question_concept','tagged_by'),
  ('practice_question_topic','tagged_by'),
  ('practice_quiz','author_id'),
  ('practice_quiz_outcome','tagged_by'),
  ('proctor_meeting','recorded_by'),
  ('proctor_summary','recorded_by'),
  ('procurement_proposal','recorded_by'),
  ('procurement_request','decided_by ordered_by received_by requested_by submitted_by'),
  ('programme_outcome','created_by'),
  ('publication','added_by removed_by'),
  ('ragging_committee_member','account_id added_by ended_by'),
  ('ragging_note','author_id'),
  ('ragging_report','closed_by'),
  ('ragging_reveal','revealed_by'),
  ('ragging_undertaking','recorded_by'),
  ('research_call','posted_by'),
  ('research_call_interest','faculty_id'),
  ('research_contribution','reviewer_id'),
  ('research_feed','added_by removed_by'),
  ('research_feed_item','decided_by'),
  ('research_opening','published_by'),
  ('research_output','reviewed_by'),
  ('research_project','decided_by lead_id'),
  ('research_team_invitation','invited_by'),
  ('resource_custodian','account_id'),
  ('resource_entry','created_by'),
  ('resource_entry_version','recorded_by'),
  ('resume_review','reviewer_id'),
  ('retention_setting','set_by'),
  ('roster_import','created_by'),
  ('scholarship_application','decided_by routed_by'),
  ('scholarship_scheme','posted_by'),
  ('search_synonym','created_by'),
  ('section_mentor','account_id assigned_by'),
  ('see_eligibility_freeze','frozen_by'),
  ('see_eligibility_rule','set_by'),
  ('semester_move','moved_by undone_by'),
  ('semester_move_student','changed_by'),
  ('service_activity','closed_by coordinator_id published_by'),
  ('service_contribution','reviewed_by'),
  ('service_desk_member','account_id added_by removed_by'),
  ('service_request','assigned_to handled_by'),
  ('service_request_route','updated_by'),
  ('signup_request','decided_by'),
  ('sport_calendar_date','published_by'),
  ('sport_department_review','reviewed_by'),
  ('sport_external_opponent','verified_by'),
  ('sport_fixture','created_by official_id result_by'),
  ('sport_kit_reservation','requester_id'),
  ('sport_result_invitation','issued_by'),
  ('sport_team','coach_id created_by'),
  ('sport_tournament','created_by'),
  ('sport_travel','decided_by requested_by'),
  ('sport_travel_request','requester_id'),
  ('sport_trip_vehicle','assigned_by'),
  ('staff_join_request','decided_by'),
  ('staff_leave','account_id hod_by principal_by requested_by'),
  ('staff_leave_policy','updated_by'),
  ('staff_support_request','answered_by requester_id'),
  ('student_admission','approved_by'),
  ('student_record_entry','decided_by'),
  ('student_representative','ended_by recorded_by'),
  ('support_service','created_by'),
  ('teaching_hour_limit','account_id set_by'),
  ('team_player','decided_by'),
  ('team_training','created_by'),
  ('timetable_period_plan','updated_by'),
  ('timetable_upload','closed_by saved_by uploaded_by'),
  ('training_invitation','marked_by'),
  ('training_session','created_by'),
  ('transport_bus','driver_id'),
  ('transport_bus_change','seen_by'),
  ('transport_disruption','created_by'),
  ('transport_disruption_notice','published_by'),
  ('transport_driver_check','driver_id'),
  ('transport_driver_command','driver_id'),
  ('transport_driver_document','driver_id'),
  ('transport_driver_end_note','driver_id'),
  ('transport_driver_leave','backup_driver decided_by driver_id'),
  ('transport_driver_message','issued_by read_by'),
  ('transport_driver_phone','backup_driver primary_driver session_driver'),
  ('transport_driver_reminder','driver_id'),
  ('transport_emergency_guidance','approved_by declined_by proposed_by'),
  ('transport_fee_status','decided_by'),
  ('transport_maintenance','cleared_by opened_by'),
  ('transport_occupancy','recorded_by'),
  ('transport_pass','issued_by revoked_by'),
  ('transport_route_teacher','faculty_id'),
  ('transport_stop_event','recorded_by'),
  ('transport_trip','created_by driver_id'),
  ('transport_trip_conductor','assigned_by'),
  ('transport_trip_setting','changed_by')
  ) x(table_name,keys), unnest(string_to_array(x.keys,' ')) k;
-- Nothing about one person: catalogues, rules, timetables, counters.
INSERT INTO erasure_rule (table_name,key,how) SELECT t,'-','none' FROM unnest(ARRAY[
  'academic_scheme', 'academic_term', 'ai_provider_call', 'aura_agent_tool_call', 'aura_ask_citation', 'aura_evaluation_result',
  'aura_invocation', 'aura_model_call', 'aura_statement_line', 'automation_rule', 'bank_question_concept', 'bank_question_outcome',
  'bank_question_version', 'budget_head', 'campus', 'campus_resource', 'certificate_fingerprint', 'cie_component',
  'club', 'club_category', 'club_template', 'cohort_indicator', 'concept_note_source', 'course',
  'course_plan_item', 'course_prerequisite', 'department', 'exam_seating_room', 'exam_seating_sitting', 'faculty_group_draft_revision',
  'fee_due_reminder', 'grant_budget_line', 'guided_key_point', 'guided_step', 'improvement_plan_goal', 'institution',
  'job', 'lab_induction_policy', 'library_import_row', 'literature_index_result', 'loan_reminder', 'mail_limit_notice',
  'mail_quota', 'operations_digest', 'opportunity_required_material', 'outcome_corrective_action', 'outcome_mapping', 'part_failure',
  'policy_scheme_threshold', 'practice_question', 'push_key', 'quick_alert_pass', 'rateLimit', 'research_milestone',
  'research_team', 'retention_run', 'rubric_criterion', 'schema_migration', 'section', 'sport_bracket_match',
  'sport_shared_result', 'sport_venue', 'teaching_room_alternative', 'tournament_entry', 'transport_boarding_device', 'transport_bus_stop',
  'transport_device', 'transport_driver_contact', 'transport_driver_report_photo', 'transport_driver_sos', 'transport_latest_position', 'transport_position',
  'transport_replacement', 'transport_route', 'transport_route_revision', 'transport_route_stop', 'transport_schedule', 'transport_speed_alert',
  'transport_speed_policy', 'transport_sticker', 'transport_stop', 'transport_stop_forecast', 'transport_stop_mirror', 'transport_update_warning',
  'transport_vehicle', 'worker_heartbeat', 'worker_schedule']) t;
INSERT INTO erasure_plain (table_name,column_names,why) VALUES
  ('attendance_planning_target','source','what the number is based on'),
  ('audit_event','action ref','a fixed word for the step, never text a person wrote'),
  ('aura_agent_run','actor_role agent','which tool or model answered, never a person''s words'),
  ('aura_ask_run','actor_role','which tool or model answered, never a person''s words'),
  ('aura_request','capability failure','which tool or model answered, never a person''s words'),
  ('aura_task','agent provider','which tool or model answered, never a person''s words'),
  ('aura_tutor_usage','model provider_request','which tool or model answered, never a person''s words'),
  ('aura_usage_reservation','model operation provider_request_id','which tool or model answered, never a person''s words'),
  ('certificate','verification_code','the code that proves a certificate is real'),
  ('certificate_fingerprint','sha256','the code that proves a certificate is real'),
  ('challenge_proposal','join_code title','the title of something a club or team still uses'),
  ('club_election','title','the title of something a club or team still uses'),
  ('club_election_ballot','candidate_id','an id'),
  ('club_achievement','title','the words of the member who claims it; this person''s own claims are deleted'),
  ('club_event','location requirements title','the title of something a club or team still uses'),
  ('club_event_material','title','the title of something a club or team still uses'),
  ('club_finance_request','sponsor_name title','the title of something a club or team still uses'),
  ('club_governance_record','effective_rules','the title of something a club or team still uses'),
  ('club_handover','incoming_id outgoing_id','an id'),
  ('club_meeting','location title','the title of something a club or team still uses'),
  ('club_notice','title','the title of something a club or team still uses'),
  ('club_project','title','the title of something a club or team still uses'),
  ('club_project_milestone','title','the title of something a club or team still uses'),
  ('club_proposal','category_id template_id','an id'),
  ('club_proposal','affiliation name purpose review_note rules','the title of something a club or team still uses'),
  ('club_research_submission','title','the title of something a club or team still uses'),
  ('club_volunteer_shift','duty','the title of something a club or team still uses'),
  ('consent_record','notice_version','which notice was accepted'),
  ('cultural_production','title venue','the title of something a club or team still uses'),
  ('cultural_rehearsal','location','the title of something a club or team still uses'),
  ('cultural_role','name','the title of something a club or team still uses'),
  ('fee_import_line','fee_code transaction_ref usn','the payment as the fee system sent it; the USN stays with it'),
  ('fee_record','code label','the fee, not the person'),
  ('incubation_milestone','title','the title of something a club or team still uses'),
  ('innovation_measurement','actor_role experiment tools','a fixed word'),
  ('ip_disclosure','title','the title of something a club or team still uses'),
  ('meeting','title','the title of something a club or team still uses'),
  ('meeting_action','title','the title of something a club or team still uses'),
  ('person_detail','usn','the USN stays with the marks, so the college can prove a result'),
  ('project_team','name','the title of something a club or team still uses'),
  ('research_experiment','title','the title of something a club or team still uses'),
  ('research_project','title','the title of something a club or team still uses'),
  ('roster_import','authorized_by source_system','where the office''s list came from'),
  ('see_eligibility_entry','reason','the rule that was not met, written by the app'),
  ('signup_request','usn','the USN stays with the marks, so the college can prove a result'),
  ('sport_team','name sport','the title of something a club or team still uses'),
  ('sport_travel_request','destination','the title of something a club or team still uses'),
  ('startup_idea','title','the title of something a club or team still uses'),
  ('student_record_entry','category','the kind of activity'),
  ('study_group','name','the title of something a club or team still uses'),
  ('team_milestone','title','the title of something a club or team still uses'),
  ('transport_bus','area code driver_name driver_phone incharge_name incharge_phone plate','the bus and its driver'),
  ('transport_sos','stop_name','the name of a bus stop'),
  ('transport_stop_removal','label','the name of a bus stop');
INSERT INTO erasure_rule (table_name,key,how) VALUES ('erasure','prepared_by','staff'),('erasure','approved_by','staff'),('erasure_rule','-','none'),('erasure_plain','-','none');

-- One row per agreed request that the office began to carry out.
CREATE TABLE erasure (
  institution_id uuid NOT NULL,
  request_id uuid NOT NULL,
  prepared_by text NOT NULL REFERENCES "user",
  prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approved_by text REFERENCES "user",
  done_at timestamptz,
  -- How many rows of each part went, were emptied or stayed. Numbers only.
  result jsonb,
  PRIMARY KEY (institution_id,request_id),
  FOREIGN KEY (institution_id,request_id) REFERENCES deletion_request,
  CHECK (approved_by <> prepared_by),
  CHECK ((approved_by IS NULL) = (done_at IS NULL) AND (done_at IS NULL) = (result IS NULL))
);
GRANT SELECT ON erasure TO nexus_app;

-- Who the request is about, as the college knows them.
CREATE FUNCTION public.erasure_person(p_institution uuid,p_request uuid, OUT account text, OUT name text, OUT email text, OUT phone text, OUT state text, OUT what text)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT r.account_id,coalesce((SELECT n.name FROM record_name n WHERE n.institution_id=p_institution AND n.account_id=r.account_id),
      nullif(btrim(u.name),''),(SELECT s.name FROM signup_request s WHERE s.institution_id=p_institution AND s.account_id=r.account_id ORDER BY s.created_at DESC LIMIT 1),u.email),
    lower(u.email),(SELECT d.phone FROM person_detail d WHERE d.institution_id=p_institution AND d.account_id=r.account_id),r.state,r.what
  FROM deletion_request r JOIN "user" u ON u.id=r.account_id WHERE r.institution_id=p_institution AND r.id=p_request;
$$;
-- The sign-in account is used somewhere else, so only this college's records go.
CREATE FUNCTION public.erasure_elsewhere(p_institution uuid,p_account text) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM membership m WHERE m.account_id=p_account AND m.institution_id<>p_institution)
    OR EXISTS (SELECT 1 FROM guardian_link g WHERE g.guardian_id=p_account AND g.institution_id<>p_institution)
    OR EXISTS (SELECT 1 FROM signup_request s WHERE s.account_id=p_account AND s.institution_id<>p_institution);
$$;
-- What has to be finished first, in words for the office. An open report to the anti-ragging committee is never named: the office may not know who made it.
CREATE FUNCTION public.erasure_waits(p_institution uuid,p_account text) RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(array_agg(x.why ORDER BY x.why),'{}') FROM (
    SELECT 'They hold or held a staff post here. Their work is part of other people''s records, so this tool does not delete it.' AS why
      WHERE EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p_institution AND m.account_id=p_account AND m.role<>'student')
    UNION ALL SELECT 'They are linked to a student as a parent or guardian. End that link first.'
      WHERE EXISTS (SELECT 1 FROM guardian_link g WHERE g.institution_id=p_institution AND g.guardian_id=p_account)
    UNION ALL SELECT 'They still have a library book or equipment. Record its return first.'
      WHERE EXISTS (SELECT 1 FROM custody_loan l WHERE l.institution_id=p_institution AND l.borrower_id=p_account AND l.returned_at IS NULL)
    UNION ALL SELECT 'Something of theirs is still open at the college. It has to be closed first. Ask them about it.'
      WHERE EXISTS (SELECT 1 FROM ragging_reporter x JOIN ragging_report r ON (r.institution_id,r.id)=(x.institution_id,x.report_id) WHERE x.institution_id=p_institution AND x.reporter_id=p_account AND r.state<>'closed')
  ) x;
$$;
CREATE FUNCTION public.erasure_office(p_institution uuid,p_actor text) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p_institution AND m.account_id=p_actor AND m.role IN ('admin','principal') AND m.ended_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM account_suspension s WHERE s.institution_id=p_institution AND s.account_id=p_actor AND s.lifted_at IS NULL);
$$;

-- What would happen now: how many rows of each part. Changes nothing.
CREATE FUNCTION public.erasure_preview(p_institution uuid,p_request uuid,p_actor text) RETURNS TABLE (part text,how text,n bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_who record;
  v_rule erasure_rule%ROWTYPE;
  v_n bigint;
  v_counts jsonb := '{}';
BEGIN
  IF NOT public.erasure_office(p_institution,p_actor) THEN RAISE EXCEPTION 'Only the college office or the principal can do this.' USING ERRCODE='NX001'; END IF;
  SELECT * INTO v_who FROM public.erasure_person(p_institution,p_request);
  IF v_who.account IS NULL THEN RETURN; END IF;
  FOR v_rule IN SELECT * FROM erasure_rule r WHERE r.how IN ('delete','blank','keep') OR r.how='account' AND NOT public.erasure_elsewhere(p_institution,v_who.account) ORDER BY r.position LOOP
    EXECUTE format('SELECT count(*) FROM %I t WHERE %s',v_rule.table_name,v_rule.condition) INTO v_n USING p_institution,v_who.account,v_who.email,v_who.phone,v_who.name,''::text;
    IF v_n>0 THEN
      v_counts := jsonb_set(v_counts,ARRAY[v_rule.part||'|'||CASE v_rule.how WHEN 'account' THEN CASE v_rule.table_name WHEN 'user' THEN 'blank' ELSE 'delete' END ELSE v_rule.how END],
        to_jsonb(coalesce((v_counts->>(v_rule.part||'|'||CASE v_rule.how WHEN 'account' THEN CASE v_rule.table_name WHEN 'user' THEN 'blank' ELSE 'delete' END ELSE v_rule.how END))::bigint,0)+v_n));
    END IF;
  END LOOP;
  RETURN QUERY SELECT split_part(x.key,'|',1),split_part(x.key,'|',2),x.value::bigint FROM jsonb_each_text(v_counts) x ORDER BY 1,2;
END $$;

-- The name typed by hand must be the person's, whatever the capitals and spaces.
CREATE FUNCTION public.erasure_named(p_typed text,p_name text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(lower(regexp_replace(btrim(p_typed),'\s+',' ','g'))=lower(regexp_replace(btrim(p_name),'\s+',' ','g')),false);
$$;

-- The first person: nothing is deleted here. Asking again after two weeks, or by somebody else, starts over.
CREATE FUNCTION public.prepare_erasure(p_institution uuid,p_request uuid,p_actor text,p_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_who record;
  v_waits text[];
BEGIN
  IF NOT public.erasure_office(p_institution,p_actor) THEN RAISE EXCEPTION 'Only the college office or the principal can do this.' USING ERRCODE='NX001'; END IF;
  PERFORM 1 FROM deletion_request r WHERE r.institution_id=p_institution AND r.id=p_request FOR UPDATE;
  SELECT * INTO v_who FROM public.erasure_person(p_institution,p_request);
  IF v_who.account IS NULL OR v_who.state<>'agreed' OR v_who.what<>'everything' THEN RAISE EXCEPTION 'This tool carries out an agreed request to delete everything. Refresh to see where this request stands.' USING ERRCODE='NX001'; END IF;
  IF v_who.account=p_actor THEN RAISE EXCEPTION 'This is your own request. Other people carry it out.' USING ERRCODE='NX001'; END IF;
  IF NOT public.erasure_named(p_name,v_who.name) THEN RAISE EXCEPTION 'The name does not match. Type it as it is shown.' USING ERRCODE='NX001'; END IF;
  v_waits := public.erasure_waits(p_institution,v_who.account);
  IF cardinality(v_waits)>0 THEN RAISE EXCEPTION '%',v_waits[1] USING ERRCODE='NX001'; END IF;
  INSERT INTO erasure (institution_id,request_id,prepared_by) VALUES (p_institution,p_request,p_actor)
    ON CONFLICT (institution_id,request_id) DO UPDATE SET prepared_by=EXCLUDED.prepared_by,prepared_at=clock_timestamp() WHERE erasure.done_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'This was already carried out.' USING ERRCODE='NX001'; END IF;
  INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id) VALUES (p_institution,p_actor,p_request,'privacy.erasure_prepared',v_who.account);
END $$;

-- The second person: everything at once, or nothing.
CREATE FUNCTION public.carry_out_erasure(p_institution uuid,p_request uuid,p_actor text,p_name text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_who record;
  v_first erasure%ROWTYPE;
  v_rule erasure_rule%ROWTYPE;
  v_waits text[];
  v_new text := 'deleted-'||gen_random_uuid()||'@deleted.invalid';
  v_n bigint;
  v_scoped boolean;
  v_how text;
  v_counts jsonb := '{}';
BEGIN
  IF NOT public.erasure_office(p_institution,p_actor) THEN RAISE EXCEPTION 'Only the college office or the principal can do this.' USING ERRCODE='NX001'; END IF;
  SELECT * INTO v_first FROM erasure e WHERE e.institution_id=p_institution AND e.request_id=p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Somebody else has to check this first. Nothing was deleted.' USING ERRCODE='NX001'; END IF;
  IF v_first.done_at IS NOT NULL THEN RAISE EXCEPTION 'This was already carried out.' USING ERRCODE='NX001'; END IF;
  IF v_first.prepared_by=p_actor THEN RAISE EXCEPTION 'You checked this first, so a second person carries it out. Nothing was deleted.' USING ERRCODE='NX001'; END IF;
  IF NOT public.erasure_office(p_institution,v_first.prepared_by) OR v_first.prepared_at<clock_timestamp()-interval '14 days' THEN
    RAISE EXCEPTION 'The first check is too old, or that person left the office. It has to be checked again. Nothing was deleted.' USING ERRCODE='NX001'; END IF;
  SELECT * INTO v_who FROM public.erasure_person(p_institution,p_request);
  IF v_who.state<>'agreed' OR v_who.what<>'everything' THEN RAISE EXCEPTION 'This request is not agreed any more. Nothing was deleted.' USING ERRCODE='NX001'; END IF;
  IF v_who.account=p_actor THEN RAISE EXCEPTION 'This is your own request. Other people carry it out.' USING ERRCODE='NX001'; END IF;
  IF NOT public.erasure_named(p_name,v_who.name) THEN RAISE EXCEPTION 'The name does not match. Type it as it is shown. Nothing was deleted.' USING ERRCODE='NX001'; END IF;
  PERFORM 1 FROM "user" u WHERE u.id=v_who.account FOR UPDATE;
  PERFORM 1 FROM membership m WHERE m.institution_id=p_institution AND m.account_id=v_who.account FOR UPDATE;
  v_waits := public.erasure_waits(p_institution,v_who.account);
  IF cardinality(v_waits)>0 THEN RAISE EXCEPTION '%',v_waits[1] USING ERRCODE='NX001'; END IF;

  FOR v_rule IN SELECT * FROM erasure_rule r WHERE r.how IN ('delete','blank','keep') OR r.how='account' AND NOT public.erasure_elsewhere(p_institution,v_who.account) ORDER BY r.position LOOP
    v_how := CASE v_rule.how WHEN 'account' THEN CASE WHEN v_rule.change IS NULL THEN 'delete' ELSE 'blank' END ELSE v_rule.how END;
    IF v_how='keep' THEN
      EXECUTE format('SELECT count(*) FROM %I t WHERE %s',v_rule.table_name,v_rule.condition) INTO v_n USING p_institution,v_who.account,v_who.email,v_who.phone,v_who.name,v_new;
    ELSE
      EXECUTE CASE v_how WHEN 'delete' THEN format('DELETE FROM %I t WHERE %s',v_rule.table_name,v_rule.condition)
        ELSE format('UPDATE %I t SET %s WHERE %s',v_rule.table_name,v_rule.change,v_rule.condition) END USING p_institution,v_who.account,v_who.email,v_who.phone,v_who.name,v_new;
      GET DIAGNOSTICS v_n = ROW_COUNT;
    END IF;
    IF v_n>0 THEN v_counts := jsonb_set(v_counts,ARRAY[v_rule.part||'|'||v_how],to_jsonb(coalesce((v_counts->>(v_rule.part||'|'||v_how))::bigint,0)+v_n)); END IF;
  END LOOP;
  -- Nobody who did a staff step anywhere is erased by this tool. Looked at last, because rows that went may have named them.
  FOR v_rule IN SELECT * FROM erasure_rule r WHERE r.how='staff' ORDER BY r.table_name,r.key LOOP
    SELECT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=format('%I',v_rule.table_name)::regclass AND a.attname='institution_id' AND NOT a.attisdropped) INTO v_scoped;
    EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM %I t WHERE t.%I=$2 AND ($1 IS NOT NULL) %s LIMIT 1) x',v_rule.table_name,v_rule.key,CASE WHEN v_scoped THEN 'AND t.institution_id=$1' ELSE '' END)
      INTO v_n USING p_institution,v_who.account;
    IF v_n>0 THEN RAISE EXCEPTION 'They also did staff work here (%), which belongs to other people''s records. Nothing was deleted.',replace(v_rule.table_name,'_',' ') USING ERRCODE='NX001'; END IF;
  END LOOP;
  INSERT INTO audit_event (institution_id,actor_id,entity_id,action,subject_id) VALUES (p_institution,p_actor,p_request,'privacy.erasure_done',v_who.account);
  UPDATE erasure SET approved_by=p_actor,done_at=clock_timestamp(),result=v_counts WHERE institution_id=p_institution AND request_id=p_request;
  RETURN v_counts;
END $$;

-- Taken back before the second person acted.
CREATE FUNCTION public.stop_erasure(p_institution uuid,p_request uuid,p_actor text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.erasure_office(p_institution,p_actor) THEN RAISE EXCEPTION 'Only the college office or the principal can do this.' USING ERRCODE='NX001'; END IF;
  DELETE FROM erasure WHERE institution_id=p_institution AND request_id=p_request AND done_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES (p_institution,p_actor,p_request,'privacy.erasure_stopped');
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.erasure_person(uuid,uuid), public.erasure_elsewhere(uuid,text), public.erasure_waits(uuid,text), public.erasure_office(uuid,text), public.erasure_named(text,text),
  public.erasure_preview(uuid,uuid,text), public.prepare_erasure(uuid,uuid,text,text), public.carry_out_erasure(uuid,uuid,text,text), public.stop_erasure(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.erasure_person(uuid,uuid), public.erasure_elsewhere(uuid,text), public.erasure_waits(uuid,text),
  public.erasure_preview(uuid,uuid,text), public.prepare_erasure(uuid,uuid,text,text), public.carry_out_erasure(uuid,uuid,text,text), public.stop_erasure(uuid,uuid,text) TO nexus_app;
