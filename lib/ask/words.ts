import { kannadaLatin, kannadaScript, kannadaTurns } from "./kannada-words";

// The words people use for things in College OS: English as typed in Indian colleges, short forms, and Hindi in English letters.
// Kannada words are in kannada-words.ts. One meaning per line; "_" joins the words of a phrase. Longer phrases are read first.
const english: Record<string, string> = {
  TODAY: "today tdy 2day todays aaj tonight", TOMORROW: "tomorrow tmrw tmr tmw 2moro 2morrow tomorrows", DAYAFTER: "day_after_tomorrow overmorrow parso", YESTERDAY: "yesterday day_before_yesterday",
  MONDAY: "monday mon somvar", TUESDAY: "tuesday tue tues mangalvar", WEDNESDAY: "wednesday wed budhvar", THURSDAY: "thursday thu thur thurs guruvar", FRIDAY: "friday fri shukravar", SATURDAY: "saturday shanivar", SUNDAY: "sunday ravivar",
  // Hindi "kal" is tomorrow or yesterday; an ask to do something can only mean tomorrow.
  KAL: "kal",
  FILLER: `talk speak contact a an the this that these those it is am are was were be been being i we me mine you your u of on at to in for from by with and or n as if so then than
    do does did can could may might shall should will would have has had having get got please pls plz plss kindly hey hi hello hii bro sir madam mam maam yaar bhai da dude ok okay or or_not aunty uncle
    hai hain ho hu hun hoon hoga ka ki ke ko mein se tak bhi aur na toh to ji karna karne karo karni kar de do dijiye batao bata kya there any some also just only now abhi here
    im ive id its wanna want_to about regarding related us our ours one ones really actually app nexus until till upto sem semester term after anything something yet still already`,
  WRONG: "wrong wrongly mistake mistakes mistakenly by_mistake incorrect incorrectly error galat galti", CORRECTION: "attendance_correction correction_request correction_requests", FAIL: "fail failed failing backlog backlogs arrear arrears", ALLOW: "allow allowed allowing permitted eligible eligibility", WRITE: "attempt",
  PRINCIPAL: "principal principals princi", CLASSTEACHER: "class_teacher class_advisor class_incharge class_in_charge", TROUBLE: "troubling teasing tease teased harassing harass harassed harassment beating beat hitting threatening threaten threatened forcing abusing abuse bothering torturing torture",
  END: "khatam mugiyutte mugiyuthe end ends ending ended finish finishes finishing finished over close closes closing", COLLEGE: "college campus", FESTIVAL: "sankranti sankranthi pongal ugadi dasara dussehra deepavali diwali christmas xmas ganesha ganesh_chaturthi ramzan eid bakrid holi shivaratri rajyotsava republic_day independence_day gandhi_jayanti varamahalakshmi new_year good_friday",
  BUSY: "busy", SLOW: "slow", PROOF: "proof", RECORDBOOK: "record records observation journal lab_manual", OTHERPERSON: "friend friends classmate classmates roommate roommates mate mates benchmate his him", HOSTEL: "hostel mess", OCCASION: "marriage wedding function ceremony native village hometown pooja puja temple death funeral cremation gruhapravesha engagement madve maduve shaadi", OVERALL: "overall total altogether lowest highest least most best worst", REOPEN: "khulega khulegi khulenge reopen reopens reopening resume resumes",
  LATEST: "latest newest new recent recently unread unopened out released", DATE: "date dates last_date", DETAIL: "name number location place amount degree", FIRST: "first", DAYPART: "subah dopahar shaam sham after_lunch lunch morning afternoon evening", OK: "safe enough", HAPPEN: "happening happen held conducted",
  PAY: "receipt receipts pay paid paying owe owed balance", FINE: "fine penalty", CANCELLED: "cancelled canceled called_off", MOVED: "moved shifted rescheduled postponed preponed", WAITING: "waiting wait not_answered not_replied unanswered", OFFICE: "office offices cell counter cabin chamber", UNENTERED: "not_entered not_yet_entered not_filled not_uploaded unentered",
  WANT: "want need needed require required chahiye chaiye chahie", SHOW: "download show search see view open check find go_to goto list display dikhao dikha dekhna dekho look give get_me tell",
  WHERE: "where wheres kahan kaha kidhar", WHEN: "when whens kab kitne_baje what_time which_time", HOW: "how why kaise", HOWMUCH: "how_much how_many kitna kitni kitne", WHAT: "yavdu yaavdu kaunsi kaunsa kaunse what whats which wat", WHO: "who whos whom kaun kon",
  MY: "my mera meri mere mujhe", NEXT: "next upcoming coming agla", ALL: "sab sabhi saare all every whole entire", STATUS: "what_happened_to what_happened_with status progress track ready reply replied replies respond responded response answered sanctioned",
  NOT: "not dont don't doesnt cant cannot no never nahi mat without except", CANCEL: "cancel withdraw revoke undo", DELETE: "delete remove erase clear", REJECT: "reject decline refuse deny",
  APPLY: "apply applying request ask raise submit_a", ADD: "add put_up create new_ make prepare draft write start_a register", SEND: "send declare put_out post publish announce tell_students inform share message msg", BOOK: "book books bk reserve booking bookings kitab",
  UPLOAD: "upload attach put", ENTER: "enter entry update fill edit entered filled", CHANGE: "postpone prepone reschedule exchange swap change switch modify shift", APPROVE: "approve approval approvals accept", TAKE: "take takes mark marked taking lena lo handling handles handle", REPORT: "report reporting",
  PENDING: "baki baaki bacha bachi pending due overdue incomplete remaining left deadline deadlines", SUBMIT: "submit submitting submission submissions submitted hand_in turn_in",
  ATTENDANCE: "attandence attendense atendence attendens attendancy attendace attendance shortage_of_attendance attendace attendnce attendanc attendence attendace attandance attn att atd atten present percentage_of_attendance upasthiti", ROLL: "roll_call rollcall roll", MISS: "miss bunk skip missed bunked skipped",
  ABSENT: "absent absentees absentee absents not_come not_came didnt_come gair_hazir", SHORTAGE: "kam kammi kadime low shortage below less short defaulters detained", PERCENT: "percentage percent pct percentages", NOTMARKED: "not_marked are_not_marked not_yet_marked has_not_marked not_taken unmarked",
  TIMETABLE: "timetable time_table tt routine", SCHEDULE: "schedule", CLASS: "teach class classes clas lecture lectures period periods session", LAB: "lab labs laboratory practical",
  IA: "ia cie internal internals internal_assessment internal_test", MARKS: "marks_sheet mark_sheet marks mark_list score scores", RESULT: "marks_card markscard marks_cards result results sgpa cgpa gpa grade grades see_result", VTU: "vtu university",
  EXAM: "exam date_sheet exams examination examinations test tests see", HALLTICKET: "hall_ticket hallticket admit_card", SEATING: "baithna baithna_hai seating seat_allotment exam_seat seat seats_plan sit", INVIGILATION: "invigilating invigilate invigilation invigilator exam_duty", QUESTIONPAPER: "previous_year_papers previous_year_paper previous_year_questions old_question_papers old_question_paper last_year_papers last_year_paper last_year_question_paper last_year_question_papers sample_paper sample_papers pyq pyqs model_paper model_papers previous_year_question_paper previous_year_question_papers question_paper question_papers qp qps previous_paper previous_papers old_papers", PREVIOUS: "previous prev old last_year year",
  NOTES: "notes note_s material materials study_material study_materials slides ppt ppts pdf textbook", SYLLABUS: "syllabus curriculum", COURSE: "course courses subject subjects sub paper",
  APPRAISAL: "appraisal appraisals appraisel self_appraisal performance_appraisal faculty_appraisal annexure",
  PRIVACY: "my_account privacy my_data your_data personal_data download_my_data data_about_me my_information",
  ACTIVITYPOINTS: "activity_points activity_point aicte aicte_points points", INTERNSHIP: "internship internships intern", PROJECT: "project projects mini_project major_project final_year_project",
  PLACEMENT: "recruitment recruiters placed placement placements job jobs company_drive drives drive career careers", OPPORTUNITY: "conference symposium hackathon hackathons competition competitions opportunity opportunities contest workshop workshops",
  ASSIGNMENT: "worksheet worksheets assignment assignments homework hw asgmt assgn", START: "shuru shuruvagutte start started starting starts begin", COMPANY: "company companies", WORK: "what_should_i_do what_to_do have_to_do work task tasks todo to_do", ARRANGE: "arrange arrangement arrangements", FORMS: "applications form forms", WISE: "wise", GRADE: "correct correction evaluate evaluation grading valuation evaluate_papers correct_papers check_work to_correct",
  FEEDBACK: "feedback comments remarks", LEARNING: "study_plan learning_plan goals planner", REVISION: "revision revise practice_questions",
  LEAVE: "leave leaves leav chutti chhutti chuti", CASUAL: "casual cl", EARNED: "earned el", MEDICAL: "sick medical ml sl fever unwell ill bimar not_feeling_well not_well not_feeling_good not_keeping_well feeling_sick feeling_unwell feeling_ill headache stomach_pain vomiting jaundice typhoid dengue hospital hospitalised hospitalized", DUTY: "duty od on_duty", HALF: "half_day halfday half aadha", SUBSTITUTE: "substitute substitution cover_class arrange_cover replacement",
  PERMISSION: "permission permit", LETTER: "letter letters application noc no_objection", FOLDER: "file files desk_page", AGAINST: "against", PRACTICE: "practice training coaching",
  BONAFIDE: "bonafide bonafied bonofide bona_fide study_certificate enrollment_letter enrolment_letter enrollment enrolment", CERTIFICATE: "certificate certificates cert", ISSUE: "issued_certificate",
  REQUEST: "requests request_status service_request service", CASES: "cases case ticket tickets", COMPLAINT: "complaint complaints complain grievance grievances shikayat",
  BROKEN: "no_current no_light no_internet no_wifi not_coming_on broken broke flickering dirty smelling jammed not_cooling not_opening not_closing not_charging blocked choked not_working isnt_working not_work damaged damage repair repairs kharab toota tuta leaking leakage leak fused stopped_working spoiled spoilt burnt fault faulty no_power no_water",
  THING: "tap taps projectors tubelight mic speaker speakers fan fans light lights tube_light bulb projector ac switch plug socket bench benches desk chair chairs table door window tap water washroom toilet wifi wi_fi internet network_connection computer pc monitor board smartboard equipment oscilloscope printer lift water_cooler",
  LOST: "left_my left_behind lost missing missing_my found_a misplaced kho_gaya gum", BELONGING: "item items things id_card idcard umbrella bag wallet bottle keys phone mobile laptop watch charger tiffin", RAGGING: "ragging ragged ragg bullying bullied", SENIORS: "seniors senior",
  INJURY: "hurt injured injury accident fire shock gas_leak hazard unsafe bleeding fell", RUDE: "rude rudely misbehaving misbehaved misbehaviour misbehave behaviour", RASH: "driving_fast driving_too_fast drives_fast rash_driving puncture tyre rash overspeeding over_speeding speeding overcrowded late_daily skipped_my_stop breakdown", PROBLEM: "problem problems issue issues",
  BUS: "bus buses gadi transport van pickup pick_up", STOP: "stop stops route routes", PASS: "pass", LATE: "late delay delayed", REACH: "reach arrive arrival come timing timings time times", DRIVER: "driver drivers", TRIP: "trip trips",
  ROOM: "staff_room room rooms classroom rm", HALL: "hall seminar_hall auditorium audi conference_room", FREE: "free available vacant empty",
  LIBRARY: "library_desk library lib", RENEW: "renew renewal extend", RETURN: "return returned", BORROWED: "borrowed took taken issued i_took",
  NOTICE: "notice notices notification circular circulars announcement announcements news announced college_announce", HOLIDAY: "holiday holidays vacation have_college is_there_college there_college college_open college_closed working_day", CALENDAR: "calendar academic_calendar important_dates calendar_of_events", EVENT: "convocation graduation freshers farewell event events fest programme program",
  FEES: "tuition fee fees payment dues challan", SCHOLARSHIP: "scholarship scholarships", FINANCE: "finance accounts",
  CLUB: "club clubs society chapter", SPORTS: "cricket trials selections sports sport cricket_team football volleyball kabaddi match ground gym", CAMP: "camp", VOLUNTEER: "volunteer volunteering nss ncc",
  MENTOR: "mentor mentors mentee mentees mentoring proctor proctee", SUPPORT: "ending_my_life end_my_life kill_myself killing_myself want_to_die going_to_die dont_want_to_live hurt_myself harm_myself hurting_myself talk_to_someone feeling sad lonely homesick tension scared afraid crying cry panic hopeless suicide suicidal counsellor counselor counselling counseling support stressed stress feeling_stressed depressed anxiety mental", HELP: "help guide tutorial_for how_to_use use_this madad manual tour",
  SETTINGS: "logout log_out sign_out language_to_kannada language_to_hindi language_to_english kannada_language app_in_kannada settings bigger_font font_bigger turn_off_alerts turn_on_alerts setting dark_mode light_mode theme language bhasha big_letters bigger_text text_size font big_text password notification_settings alerts", PROFILE: "usn roll_number roll_no reg_number register_number registration_number profile my_details details skills", PARENT: "dad mom mummy daddy appa amma parent parents guardian guardians father mother papa mummy",
  GROUP: "study_group study_groups group groups", POLICY: "policy policies rule rules regulation regulations", AURA: "aura ai_assistant assistant", QUESTION: "question questions doubt", BANK: "bank",
  STUDENT: "student students learners children", TEACHER: "teacher teachers faculty staff lecturer professor", HOD: "hod hods head heads head_of_department", JOIN: "joined join joining admission admissions signup", IMPORT: "import excel csv bulk_add sheet", DEPARTMENT: "department departments dept branch eee ece cse ise mech aiml ec ee cs cv", SECTION: "section sections",
  SETUP: "setup set_up configure", AUDIT: "audit audit_log log logs who_changed history_of_changes changed", AUTOMATION: "automation automatic scheduled_messages", ASSIGN: "assign allot allocate teaches",
  MEETING: "meeting meetings mom minutes_of_meeting minutes", RESEARCH: "research funding grant grants publication publications patent", OUTCOMES: "outcomes outcome co_po co_po_mapping copo po co attainment", PURCHASE: "purchase buy procurement quotation indent", BUDGET: "spent budget budgets spending expense expenses",
  ACCREDITATION: "naac nba accreditation evidence iqac", INDICATORS: "indicators key_numbers statistics stats analytics dashboard", RESOURCE: "electricity electricity_bill water_usage power_usage energy waste usage", PARTNER: "mou partnership partnerships industry", DECISION: "simulation simulate what_happens_if rule_changes", INNOVATION: "innovation", IMPROVEMENT: "improvement action_plan",
  COMPARE: "compare comparison", INVENTORY: "inventory", CONDONE: "condonation condone detention", EXCEPTION: "attendance_exception exception excuse", ACCESS: "access",
  SALARY: "salary payslip pay_slip salary_slip", HISTORY: "history past",
  PURPOSE: "bank_account bank loan passport visa pan aadhaar aadhar ksrtc railway hostel_admission sim_card", PEOPLE: "people persons members seats",
};

/** Meanings that only shape a sentence: they count little when a meaning is weighed, but two asks can differ by them. */
const light = new Set(["WANT", "SHOW", "WHERE", "WHEN", "HOW", "HOWMUCH", "WHAT", "WHO", "MY", "NEXT", "ALL", "REACH", "PERCENT", "PEOPLE", "PREVIOUS", "SECTION", "SUBJECT", "PROBLEM", "AGAINST", "FOLDER", "PRACTICE", "WISE", "ARRANGE", "START", "COMPANY", "FORMS", "LATEST", "DATE", "DETAIL", "FIRST", "DAYPART", "OK", "HAPPEN", "PAY", "FINE", "OFFICE", "END", "COLLEGE", "OVERALL", "RECORDBOOK", "PROOF", "SLOW", "TROUBLE"]);
const medium = new Set(["APPLY", "ADD", "SEND", "ENTER", "TAKE", "STATUS", "UPLOAD", "SUBMIT", "REPORT", "CHANGE", "REQUEST", "STUDENT", "CLASS"]);
export const weight = (meaning: string) => light.has(meaning) ? 0.25 : medium.has(meaning) ? 0.6 : 1;

type Entry = { words: string[]; meaning: string };
const entries: Entry[] = [], single = new Map<string, string>(), script: [string, string][] = [];
const phrases = new Map<string, Entry[]>();
for (const source of [english, kannadaLatin, kannadaScript]) for (const [meaning, list] of Object.entries(source)) for (const item of list.split(/\s+/).filter(Boolean)) {
  const words = item.split("_").filter(Boolean);
  if (words.length === 1) { if (!single.has(words[0])) single.set(words[0], meaning); if (source === kannadaScript) script.push([words[0], meaning]); }
  else { const entry = { words, meaning }; entries.push(entry); phrases.set(words[0], [...(phrases.get(words[0]) ?? []), entry]); }
}
for (const list of phrases.values()) list.sort((a, b) => b.words.length - a.words.length);
script.sort((a, b) => b[0].length - a[0].length);
const spellable = [...single.keys()].filter(word => word.length >= 5 && /^[a-z]+$/.test(word) && single.get(word) !== "FILLER");
// Everyday words that are one letter from a College OS word and are not a slip for it.
const realWords = new Set(`those there their about after where which while close light night right might sight fight early daily ready party paper power tower lower water later latter letter better matter master
  leaves other mother brother father board stage price place space track truck trick three these theme large merge class glass grass plant plans point paint print pound found round sound bound house horse course
  math maths mathematics signals signal networks network machine machines control controls digital power electronics electrical science engineering system systems communication design circuit circuits logic analog python java`.split(/\s+/));

/** Ordinary words of talk that say nothing about what is wanted. Read last, so none of them hides a word above; every other word nobody listed is
 * taken for something the box does not know, often a name. */
for (const word of `above over din dina bhul bhool forgot he she they them their its but because since while though however into onto onward very much too more again soon fast quick quickly urgent urgently asap immediately properly exactly even ever thing think know said say says saying asked told came go going gone went give gives given giving gave let lets keep kept thanks thank ok same other another else kindly year people guys boss anna akka sirs mams ones around able try tried trying happens per son daughter child kid ward stand standing overall_please good bad nice like till_now so_far right_now at_all or_no nothing clear currently presently dear respected ma
  able actual actually advance after again ago along already always am among anybody anyhow anyone anyways anywhere apart appear aside ask asks away back based basically became become been before begin behind believe below besides between beyond bit both bring brought busy call called calling care case certain
  chance chances cheap choose clearly click complete completed completely concerned confused confirm confirmed confusion considered consider contain correctly couple currently daily day days deal decide decided definitely detail did different difficult directly doing doubtful down during early easily easy effect either else enough
  especially etc every everybody everyone everything expected explain explained extra face fact far feel few final finally fine forget forgot found fully further future general generally getting guess half happy hard hardly heard hence hope hour hours how however idea ill important include included including indeed instead
  interested inside issue join kind known large later least leaving less level likely little live long longer looking lot lots main mainly many matter maybe mean means meant mention mentioned middle mine minute minutes moment more most mostly move myself near nearly necessary needs neither nice normal normally note noted now number often
  oh old once onwards opening option options order others otherwise outside own particular past perhaps personally place plan planning play plus possible possibly probably proper purpose question quite rather reach real reason reasons regular regularly related remember reply respective right saw second seconds seem seems seen self sent
  serious seriously several shift short shown side simple simply single small somebody somehow someone sometimes somewhere speaking special specific spot stay staying step still stuck such sudden suddenly suppose supposed sure talking therefore though thought through throughout tired together tonight top totally towards true truly type under
  understand unless unable understood unknown updated use used useful using usual usually various via wait wants week well went whenever wherever whether whichever whose willing wish within without wonder wondering word words worry worried worth would write writing yeah yep yes yours yourself
  aur bas bahut bhaiya didi abhi aisa kaisa kuch kahi kyu kyun kyon liye wala wali wale raha rahi rahe tha thi thay gaya gayi gaye hua hui hue hoti hota milega milegi mil mila milta lag laga lagta sakta sakte sakti sakthe pata chal hum tum aap apna apni mujhko humko isme usme kaafi zyada thoda sirf wapas phir fir matlab bolo bol suno accha acha theek thik chalo baje
  ne baad pehle pahle taught madidina madidna madidena madidini madidivi madidiya haakidini crossed cross aayenge aayega aayegi aaenge ayega ayegi ayenge honge jaata jaate jaati uthna running runs run coming comes came comeback gonna gotta sending bring brings brought supposed usually hopefully somewhat whichever everytime attended counted counts count recorded shows display displayed mentioned written wrote
  cleared collected collect standing sits sitting located situated exact exactly actual remember reminded remind told tells called names named sort type types no num website portal login system screen page tab button option menu
  link links photo pic image copy original xerox print printout hard soft colour color black white boy girl boys girls team member members neighbour person sirr sirji mamji teacherji morningg eve noon midnight oclockk weekend
  weekends beginning fastly jaldi tabhi kabhi hamesha roz agar lekin magar ye yeh wo woh vo uska uski iska iski inka unka jaana jana jaye jayega jaunga jaungi lena lene dena dene deni diya diye di le lo liya liye rakha chuka hain
  hein chalega chahta chahti bataiye bataye bataaye batado sun suniye andar bahar upar samajh tera teri tumhara hamara hamari humara humari sabse kuchh koi kisi waha wahan yaha yahan yahi wahi idhar udhar jab jo jis jiska unko
  usko isko maine mene humne ongoing planned scheduled fixed final finalised finalized fix exist exists existing visible seeing saw look looks looked wondering curious silly literally honestly btw fyi lol haha omg idk ngl
  tbh rly rlly srsly
  asking ya aaye aaya aayi aayega aayegi aati aata bharna compulsory minimum maximum online batch attend attending attended feel haakidru hakidru haakidre hakidre haakidare hakidare idde sister sisters cousin cousins uncles showing newly slot clock oclock o gante gantege reached applied aa ah haan han na nah naa`.split(/\s+/)) if (!single.has(word)) single.set(word, "FILLER");

/** A word that means something here or in everyday talk: it was typed on purpose, so no search puts another in its place. */
export const knownWord = (word: string) => single.has(word) || realWords.has(word) || [...phrases].some(([first, list]) => first === word || list.some(e => e.words.includes(word)));

/** Letters changed, added, dropped or swapped between two words, up to `most`. */
export function distance(a: string, b: string, most: number) {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = [], last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(row[j - 1] + 1, last[j] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    before = last; last = row;
  }
  return last[b.length];
}

function meaningOf(word: string): { meaning: string; slip: boolean; far?: boolean } | null {
  const exact = single.get(word);
  if (exact) return { meaning: exact, slip: false };
  // The same word with an ending ("uploaded", "submissions") is no slip of the pen.
  const stem = /^([a-z]{4,}?)(?:s|es|ed|d|ing)$/.exec(word)?.[1], ending = stem && !realWords.has(word) ? (/([a-z])\1$/.test(stem) ? [stem] : [stem, `${stem}e`]).map(w => single.get(w)).find(m => m && m !== "FILLER") : undefined;
  if (ending) return { meaning: ending, slip: false };
  if (/\p{Script=Kannada}/u.test(word)) { const hit = script.find(([start]) => start.length >= 3 && word.startsWith(start)); return hit ? { meaning: hit[1], slip: false } : null; }
  // Kannada in English letters puts the person, the time and "please" at the end of the verb: such a word is talk, whatever its stem is.
  if (/^[a-z]{3,}(?:bahud[au]|beku?|beka|bekagide|t+h?ira+|t+h?a+re|t+h?ini|t+h?ide|t+h?ive|akke|okke|alikke|agalla|olla|idira+|idd?ira|idd?ini|idd?ivi|idd?are|agutt[ae]|utt?h?ade)$/.test(word)) return { meaning: "FILLER", slip: false };
  if (word.length < 4 || realWords.has(word) || !/^[a-z]+$/.test(word)) return null;
  const most = word.length >= 8 ? 2 : 1;
  const near = spellable.filter(w => w[0] === word[0] && distance(word, w, most) <= most);
  const meanings = [...new Set(near.map(w => single.get(w)!))];
  return meanings.length === 1 ? { meaning: meanings[0], slip: true, far: !near.some(w => distance(word, w, 1) <= 1) } : null;
}

/** Short forms from phone typing, written out before anything is read. A form that is also a word of its own here ("hw", homework) is left alone. */
const typed: Record<string, string> = { shud: "should", shld: "should", cud: "could", wud: "would", nxt: "next", wen: "when", whn: "when", whr: "where", wer: "where", wre: "where", wat: "what", wht: "what", wats: "what", hv: "have", hav: "have", abt: "about", bcoz: "because", bcz: "because", coz: "because", cuz: "because", dis: "this", dat: "that",
  evry: "every", tym: "time", frm: "from", wid: "with", cls: "class", clg: "college", clge: "college", colg: "college", ppl: "people", dnt: "dont", cnt: "cant", b4: "before", r: "are", u: "you", ur: "your", yr: "year", gonna: "going to", rn: "right now", wch: "which", whch: "which", mny: "many", mch: "much", tdays: "today", yday: "yesterday", ystrdy: "yesterday", prev: "previous", asgn: "assignment", assgnmnt: "assignment", attndnc: "attendance", atndnc: "attendance", tmng: "timing",
  howmany: "how many", howmuch: "how much", hows: "how is", wheres: "where is", whens: "when is", wheni: "when i", whatis: "what is", phn: "phone", fone: "phone", mob: "mobile", yest: "yesterday", ystday: "yesterday", mrng: "morning", aftn: "afternoon", evng: "evening", plis: "please", teh: "the", tht: "that", thn: "then", lst: "last", clss: "class", clas: "class", clases: "classes", rslt: "result", xam: "exam", xams: "exams", exm: "exam", exms: "exams", mrks: "marks", mrk: "mark", subj: "subject", evn: "even" };
/** Hindi verbs and everyday turns in English letters, put into the English words that every reader here knows, so that a turn of speech is learned once
 * and not in every rule. Needs a Hindi reader. The Kannada ones are in ./kannada-words.ts. */
const hindiTurns: [string, string][] = [
  ["gone", "nikal ?(?:gaya|gayi|gya|gyi|chuk[aei])|chal[aei] (?:gaya|gayi|gaye)"], ["cancelled", "cancel (?:hua|hui|ho ?gaya|ho ?gayi|kar diya|hai)"], ["postponed", "postpone (?:hua|hui|ho ?gaya|ho ?gayi|kar diya|hai)"], ["teaches", "padh?a+t(?:a|e|i)|padha+(?:yenge|enge)"], ["taught", "padh?a+ya"], ["fever", "bu(?:k|kh)a+r"], ["sick", "bima+r|tabiya?t (?:kharab|theek nahi)"],
  ["cannot come", "nahi+n? aa? ?(?:sakta|sakti|paunga|paungi|raha|rahi)|(?:aa|aane) nahi+ (?:sakta|sakti|paunga|paungi)"], ["what to do", "kya kar(?:u|un|oon|oo|e|en|na|ein)?"], ["what happened", "kya (?:kya )?hua|kya ho gaya"],
  ["lost", "kho ?(?:gaya|gayi|gya|gyi|diya)|gum (?:gaya|gayi|ho gaya|ho gayi)"], ["over", "khat(?:a)?m ho (?:gaya|gayi|gaye|chuk[aei])|ho ?chuk[aei]"], ["left", "bac(?:h|hh)[aei] (?:hai|hain|h|he)"],
  ["change", "badal(?:na|wana|vana|ne|o|u|un|oon)|badl(?:na|wana|vana|i)"], ["changed", "badal ?(?:gaya|gayi|gaye|di|diya)"], ["late", "der (?:se|hai|ho)"], ["come", "aa?ye? (?:hain?|the|kya)|a+ (?:rahe|raha|rahi) hai+n?"], ["not come", "nahi+n? a+y(?:a|e|i)"],
  ["checked", "check (?:kiya|kiye|ho ?gaya|ho ?gayi|kar ?(?:diya|liya))|ja+n?ch(?:a|i|e)? (?:kiya|liya)"], ["friend", "dost|yaar ka|yaar ki"], ["who", "kisne|kisko|kiska|kiski|kiske"], ["which", "konsa|konsi|kaun ?s(?:a|i|e)"], ["how to", "kaise kar(?:e|u|na|te|en|oon)?"], ["until", "tak(?= |$)"], ["reached", "pahu?nch(?:a|i|e|ega|egi)"],
];
const turns: [RegExp, string][] = [...hindiTurns, ...kannadaTurns].map(([english, said]) => [new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${said})(?![\p{L}\p{N}])`, "gu"), english]);
/** "Miss kiya", "bunk madide": the verb beside the English word puts it in the past. */
const done = /\b(miss|bunk|skip) (?:kiya|kiye|kar diya|kardiya|ki|ho gaya|hogaya|ho gayi|hua|hui|hue|gaya|gayi|aytu|aaytu|madide|madidde|madidini|aagide|agide)\b/g;
/** "My last mark" is a score; "mark attendance" is something to do. */
const oneMark = /\b(my|highest|lowest|best|worst|latest|last|total|ia|cie|internal) mark\b/g;
export const spelledOut = (text: string) => turns.reduce((said, [from, to]) => said.replace(from, to), text.replace(/[a-z0-9]+/g, word => typed[word] ?? ended(word) ?? apart(word)).replace(done, "missed")).replace(oneMark, "$1 marks").replace(/\b(phone|mobile|contact|whatsapp|roll|seat|bench|reg|register|registration) no\b/g, "$1 number");
/** An English word with a Kannada ending: "roominalli" (in the room), "classige" (to the class), "examinda". Only where the rest is a word of this list. */
function ended(word: string) {
  const stem = single.has(word) || realWords.has(word) ? undefined : /^([a-z]{3,}?)(?:inalli|nalli|dalli|alli|inda|ige|ge|annu|gala|galu|u)$/.exec(word)?.[1];
  return stem && single.has(stem) && single.get(stem) !== "FILLER" ? stem : undefined;
}
/** "nextexamwhen": words typed without spaces, cut only where every piece is a word of this list and two of them say something. A name, a subject or a
 * near miss of one word is never cut. */
const pieces = new Set("is my to do in me am ia on at of hw cl the for and how are any was did has ka ki ke se hai nale".split(" "));
function apart(word: string): string {
  if (word.length < 6 || word.length > 40 || !/^[a-z]+$/.test(word) || single.has(word) || realWords.has(word) || phraseWord(word)) return word;
  const best: (string[] | null)[] = [[]];
  for (let end = 1; end <= word.length; end++) { best[end] = null;
    for (let from = Math.max(0, end - 14); from < end; from++) { const piece = word.slice(from, end), before = best[from];
      if (before && (piece.length >= 4 || pieces.has(piece) || piece.length === 3 && single.has(piece) && single.get(piece) !== "FILLER") && (single.has(piece) || pieces.has(piece)) && (!best[end] || before.length + 1 < best[end]!.length)) best[end] = [...before, piece]; } }
  const cut = best[word.length], says = cut?.filter(p => single.has(p) && single.get(p) !== "FILLER") ?? [];
  return cut && says.length >= 2 && says.some(p => p.length >= 4) ? cut.join(" ") : word;
}
const phraseWord = (word: string) => [...phrases].some(([first, list]) => first === word || list.some(e => e.words.includes(word)));

export type Read = { word: string; meaning: string | null; slip?: boolean; /** Two letters away: only ever a suggestion ("convocation" is not "condonation"). */ far?: boolean };
export const normal = (text: string) => spelledOut(text.normalize("NFKC").toLowerCase()).replace(/[’`]/g, "'").replace(/\b(ia|cie)(\d)\b/g, "$1 $2").replace(/\bma'am\b/g, "maam").replace(/n't\b/g, "nt").replace(/'(s|re|m|ll|ve|d)\b/g, " ")
  .replace(/[^\p{L}\p{M}\p{N}:./-]+/gu, " ").replace(/[./:-]+(?=\s|$)|(?<=^|\s)[./:-]+/g, " ").replace(/(\d)(am|pm|st|nd|rd|th)\b/g, "$1 $2").replace(/\s+/g, " ").trim();

/** Every word with its meaning, phrases first; a word nobody listed keeps no meaning. */
export function read(text: string): Read[] {
  const words = normal(text).split(" ").flatMap(word => /^[\d./:-]+$/.test(word) ? [word] : word.split(/[./:-]+/)).filter(Boolean).slice(0, 40), out: Read[] = [];
  for (let i = 0; i < words.length;) {
    const phrase = phrases.get(words[i])?.find(entry => entry.words.every((w, k) => words[i + k] === w));
    if (phrase) { out.push({ word: phrase.words.join(" "), meaning: phrase.meaning }); i += phrase.words.length; continue; }
    const hit = meaningOf(words[i]);
    out.push({ word: words[i], meaning: hit?.meaning ?? null, ...(hit?.slip ? { slip: true } : {}), ...(hit?.far ? { far: true } : {}) });
    i++;
  }
  return out;
}
