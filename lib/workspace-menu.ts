import type { Role } from "./scope";
import type { IconName } from "../app/experience/workspace-icon";

// The one menu of the app (28 Dec): which pages each role has, in at most six plain groups, with a short dock for the pages used every
// day. The side menu, the phone's More sheet, the search and the groups on each home all read this file, so they can never differ.
// It only decides what is offered. Every page checks the person's role and college again when it opens.
/** short: one word for the phone's menu bar, where the full name would not fit. */
type Page = { label: string; short?: string; icon: IconName; hint: string };

const main = {
  "/academics": { label: "My academics", icon: "grad", hint: "Attendance, marks, work and exams for each subject" },
  "/materials": { label: "Study materials", short: "Materials", icon: "library", hint: "Notes, slides and question papers for each subject" },
  "/activity-points": { label: "Activity points", icon: "award", hint: "AICTE points VTU needs for the degree" },
  "/internships": { label: "Internships and projects", icon: "briefcase", hint: "Internship, mini project and final-year project" },
  "/subjects": { label: "Class subjects", icon: "book", hint: "Subjects taught in each class" },
  "/marks": { label: "Internal marks", short: "Marks", icon: "chart", hint: "Internal assessment marks, subject by subject" },
  "/results": { label: "Results and SGPA", icon: "grade", hint: "Your VTU grades, SGPA and CGPA" },
  "/guardians": { label: "Guardian access", icon: "shield", hint: "What parents can see" },
  "/fees": { label: "Fees & dues", icon: "wallet", hint: "What you have paid and still owe" },
  "/finance": { label: "Fees and payments", icon: "rupee", hint: "Payments and receipts" },
  "/opportunities": { label: "Opportunities", icon: "compass", hint: "Events, competitions and programmes" },
  "/": { label: "Today", icon: "home", hint: "Your day at a glance" },
  "/timetable": { label: "Timetable", icon: "calendar", hint: "Your classes this week" },
  "/letters": { label: "Letter drafts", icon: "mail", hint: "Write a letter to the office" },
  "/grading": { label: "Check work", icon: "grade", hint: "Check and mark what students submitted" },
  "/notices": { label: "Notices", icon: "notice", hint: "Messages from your college" },
  "/clubverse": { label: "CLUBVERSE", icon: "hash", hint: "Clubs and campus groups" },
  "/aura": { label: "AURA", icon: "spark", hint: "Ask a question about your studies" },
  "/aura/agents": { label: "AURA agents", icon: "cpu", hint: "Assistants that help the office" },
  "/requests": { label: "Service requests", icon: "send", hint: "Ask the office for something" },
  "/automation": { label: "Automation", icon: "bolt", hint: "Messages and jobs the app runs by itself" },
  "/audit": { label: "Audit log", icon: "scroll", hint: "Who changed what, and when" },
  "/history": { label: "Assessment history", icon: "history", hint: "Your past marks and feedback" },
  "/calendar": { label: "Calendar", icon: "clock", hint: "Dates, events and deadlines" },
  "/mentoring": { label: "Mentoring", icon: "mentor", hint: "Mentors, mentees and their notes" },
  "/cases": { label: "Cases", icon: "folder", hint: "Problems you reported and their replies" },
  "/exams": { label: "Examinations", icon: "exam", hint: "Exam dates, rooms and hall details" },
  "/policies": { label: "Policies", icon: "scale", hint: "College rules in force" },
  "/growth": { label: "Development and research", icon: "flask", hint: "Research and funding" },
  "/work": { label: "My work", icon: "inbox", hint: "Things waiting for you to do" },
  "/certificates": { label: "Certificates", icon: "award", hint: "Certificates you earned" },
  "/meetings": { label: "Meetings", icon: "video", hint: "Plan meetings and note what was agreed" },
  "/settings": { label: "Settings", icon: "gear", hint: "Alerts, text size and language" },
  "/sports": { label: "Sports", icon: "trophy", hint: "Teams, matches and practice" },
  "/careers": { label: "Careers", icon: "briefcase", hint: "Jobs, internships and placement" },
  "/facilities": { label: "Rooms, labs and library", icon: "building", hint: "Book rooms and labs, borrow books" },
  "/outcomes": { label: "Outcomes", icon: "target", hint: "What each course should teach" },
  "/transport": { label: "Transport", icon: "bus", hint: "Your bus and pickup stop" },
  "/approvals/students": { label: "Student approvals", short: "Approvals", icon: "usercheck", hint: "Students asking to join, waiting for a yes" },
  "/approvals/staff": { label: "Staff approvals", icon: "usercheck", hint: "Staff asking to join, waiting for a yes" },
  "/search": { label: "Search", icon: "search", hint: "Find a person, class or record" },
  "/learning": { label: "My learning", icon: "learn", hint: "Your goals, notes and study plan" },
  "/support": { label: "Support services", icon: "buoy", hint: "Help and counselling services" },
  "/decisions": { label: "Decision simulation", icon: "branch", hint: "Try a rule change before making it" },
  "/innovation": { label: "Innovation lab", icon: "flask", hint: "New ways of working, compared with today" },
  "/indicators": { label: "Cohort indicators", icon: "chart", hint: "Key numbers for each class and term" },
  "/sustainability": { label: "Resource use", icon: "leaf", hint: "Electricity, water and waste" },
  "/groups": { label: "Study groups", icon: "people", hint: "Study with classmates" },
  "/profile": { label: "My profile", icon: "user", hint: "What others can see about you" },
  "/questions": { label: "Question bank", icon: "question", hint: "Questions saved for tests" },
  "/improvement": { label: "Improvement actions", icon: "trend", hint: "Fixes with an owner and a date" },
  "/accreditation": { label: "Accreditation evidence", icon: "badge", hint: "Proof for inspections" },
  "/partnerships": { label: "Industry partnerships", icon: "link", hint: "Agreements with companies" },
  "/catalog": { label: "Course catalog", icon: "library", hint: "All courses in the college" },
  "/admin": { label: "College setup", short: "Setup", icon: "sliders", hint: "Departments, classes, subjects and staff" },
  "/scholarships": { label: "Scholarships", icon: "grad", hint: "Scholarships you can apply for" },
  "/procurement": { label: "Purchase requests", icon: "cart", hint: "Ask to buy something" },
  "/budgets": { label: "Budgets and spending", icon: "pie", hint: "Money planned and spent" },
  "/volunteering": { label: "Volunteering", icon: "heart", hint: "Ways to help and hours served" },
  "/help": { label: "Help", icon: "help", hint: "How to use NEXUS, step by step" },
  "/feedback": { label: "Course feedback", icon: "trend", hint: "How each course is going, without names" },
  "/leave": { label: "Leave", icon: "clock", hint: "Ask for leave and see replies" },
} satisfies Record<string, Page>;

/** Pages with their own address that used to be reachable only from a home board or another page. */
const more = {
  "/overview": { label: "Full overview", icon: "chart", hint: "Charts, lists and reports for your role" },
  "/notifications": { label: "Your alerts", icon: "notice", hint: "Everything the app has told you" },
  "/assignments": { label: "My assignments", icon: "check", hint: "Work to hand in, by when it is due" },
  "/eligibility": { label: "Exam eligibility", icon: "check", hint: "Who can sit each exam, and condonation" },
  "/attendance-exceptions": { label: "Attendance exceptions", icon: "clock", hint: "Absences excused for a reason" },
  "/timetable/grid": { label: "Weekly timetable", icon: "calendar", hint: "Each class's week on one page" },
  "/mentoring/diary": { label: "Proctor records", icon: "mentor", hint: "Meetings between mentors and their students" },
  "/mentoring/record": { label: "Student record", icon: "scroll", hint: "One page for one student, ready to print" },
  "/mentoring/ptm": { label: "Parent and teacher meetings", icon: "people", hint: "Meeting dates, places and what was agreed" },
  "/cases/anti-ragging": { label: "Anti-ragging", icon: "shield", hint: "Report ragging, and what was done" },
  "/approvals/delegated": { label: "Decisions passed on", icon: "usercheck", hint: "Approvals handed to someone else, and name corrections" },
  "/department/dependencies": { label: "Waiting on other offices", icon: "clock", hint: "What your department needs from others" },
  "/department-clubs": { label: "Department clubs", icon: "hash", hint: "Clubs linked to your department" },
  "/facilities/labs": { label: "Department laboratories", icon: "building", hint: "Labs, equipment and who looks after them" },
  "/sports/department": { label: "Department sports", icon: "trophy", hint: "Teams and matches of your department" },
  "/teacher-profile": { label: "Teacher profile", icon: "user", hint: "Teaching, qualifications and papers in one place" },
  "/appraisal": { label: "Yearly appraisal", icon: "badge", hint: "A teacher's year, their words and next targets" },
  "/publications": { label: "Publications", icon: "scroll", hint: "Papers written by teachers" },
  "/admin/students": { label: "Student records", icon: "people", hint: "Names, USNs and classes of every student" },
  "/admin/pilot-health": { label: "Setup progress", icon: "target", hint: "Who is waiting and what is left to set up" },
  "/admin/semester": { label: "Next semester", icon: "calendar", hint: "Move a class to its next semester" },
  "/transport/buses": { label: "Bus list", icon: "bus", hint: "Buses, riders and pickup times" },
  "/transport/setup": { label: "Set up routes", icon: "sliders", hint: "Put routes and stops on the map" },
  "/transport/gps-check": { label: "Bus location check", icon: "target", hint: "Whether each bus phone sends its place" },
  "/transport/board": { label: "Bus boarding screen", icon: "check", hint: "For a parked bus" },
  "/transport/safety": { label: "Transport safety", icon: "shield", hint: "What to do in an emergency" },
} satisfies Record<string, Page>;

export type PagePath = keyof typeof main | keyof typeof more;
export const menuPages: Record<PagePath, Page> = { ...main, ...more };

type Menu = { dock: PagePath[]; groups: [name: string, pages: PagePath[]][] };
export const menus: Record<Role, Menu> = {
  student: { dock: ["/", "/timetable", "/materials", "/notices"], groups: [
    ["Classes and work", ["/assignments", "/exams", "/calendar", "/learning", "/feedback", "/groups", "/aura", "/catalog"]],
    ["Attendance and marks", ["/academics", "/mentoring/record", "/marks", "/results", "/history", "/activity-points", "/internships", "/certificates", "/outcomes"]],
    ["Bus, fees and library", ["/transport", "/facilities", "/fees", "/finance", "/scholarships"]],
    ["Clubs, sports and jobs", ["/clubverse", "/sports", "/opportunities", "/careers", "/volunteering"]],
    ["Ask for help", ["/requests", "/cases", "/cases/anti-ragging", "/mentoring", "/support", "/letters", "/aura/agents"]],
    ["You and settings", ["/profile", "/overview", "/notifications", "/guardians", "/policies", "/search", "/settings", "/help"]],
  ] },
  faculty: { dock: ["/", "/timetable", "/notices", "/marks"], groups: [
    ["Teaching", ["/grading", "/materials", "/feedback", "/exams", "/questions", "/calendar", "/catalog", "/outcomes"]],
    ["Your students", ["/approvals/students", "/mentoring", "/mentoring/record", "/activity-points", "/internships", "/eligibility", "/guardians"]],
    ["Your work and leave", ["/teacher-profile", "/work", "/leave", "/appraisal", "/meetings", "/cases", "/letters", "/procurement", "/improvement"]],
    ["Research and growth", ["/growth", "/publications", "/partnerships", "/aura", "/aura/agents"]],
    ["Campus", ["/transport", "/facilities", "/clubverse", "/sports", "/volunteering"]],
    ["Settings and help", ["/overview", "/notifications", "/search", "/support", "/policies", "/settings", "/help"]],
  ] },
  hod: { dock: ["/", "/timetable", "/notices", "/approvals/students"], groups: [
    ["People", ["/work", "/leave", "/appraisal", "/meetings", "/mentoring/record", "/teacher-profile", "/mentoring/diary", "/mentoring/ptm", "/guardians"]],
    ["Classes and teaching", ["/subjects", "/admin/semester", "/timetable/grid", "/materials", "/feedback", "/catalog", "/outcomes", "/growth"]],
    ["Attendance and marks", ["/marks", "/eligibility", "/attendance-exceptions", "/exams", "/activity-points", "/internships"]],
    ["Requests and buying", ["/cases", "/cases/anti-ragging", "/department/dependencies", "/procurement", "/budgets", "/letters"]],
    ["Reports and plans", ["/overview", "/accreditation", "/improvement", "/partnerships", "/decisions", "/innovation", "/policies"]],
    ["Campus and settings", ["/facilities", "/facilities/labs", "/department-clubs", "/sports", "/sports/department", "/support", "/notifications", "/search", "/settings", "/help"]],
  ] },
  admin: { dock: ["/", "/approvals/students", "/admin", "/notices"], groups: [
    ["People", ["/approvals/staff", "/admin/students", "/work", "/leave", "/meetings", "/mentoring", "/guardians"]],
    ["Classes and exams", ["/subjects", "/admin/semester", "/timetable", "/exams", "/materials", "/catalog", "/outcomes", "/activity-points", "/internships"]],
    ["Requests and letters", ["/requests", "/cases", "/cases/anti-ragging", "/certificates", "/letters", "/support", "/policies"]],
    ["Money", ["/fees", "/finance", "/scholarships", "/budgets", "/procurement"]],
    ["Campus", ["/transport/buses", "/facilities", "/clubverse", "/sports", "/volunteering", "/careers", "/opportunities", "/partnerships", "/growth"]],
    ["Reports and settings", ["/overview", "/admin/pilot-health", "/automation", "/audit", "/indicators", "/accreditation", "/improvement", "/sustainability", "/innovation", "/aura/agents",
      "/notifications", "/search", "/settings", "/help"]],
  ] },
  principal: { dock: ["/", "/notices", "/work"], groups: [
    ["People and requests", ["/mentoring/record", "/leave", "/appraisal", "/meetings", "/teacher-profile", "/cases", "/cases/anti-ragging", "/approvals/delegated", "/letters"]],
    ["Classes and results", ["/timetable", "/exams", "/eligibility", "/materials", "/feedback", "/catalog", "/outcomes", "/activity-points", "/internships"]],
    ["Reports", ["/overview", "/indicators", "/accreditation", "/improvement", "/sustainability", "/automation", "/aura/agents"]],
    ["Money", ["/finance", "/budgets", "/procurement", "/scholarships"]],
    ["Rules and plans", ["/policies", "/decisions", "/innovation", "/partnerships", "/growth", "/publications"]],
    ["Campus and settings", ["/transport", "/careers", "/support", "/notifications", "/search", "/settings", "/help"]],
  ] },
  transport: { dock: ["/", "/transport", "/cases", "/notices"], groups: [
    ["Buses and routes", ["/transport/buses", "/transport/setup", "/transport/gps-check", "/transport/safety", "/aura/agents"]],
    ["Settings and help", ["/notifications", "/support", "/settings", "/help"]],
  ] },
  driver: { dock: ["/", "/transport", "/cases", "/notices"], groups: [
    ["On the bus", ["/transport/board", "/transport/safety"]],
    ["Settings and help", ["/notifications", "/support", "/settings", "/help"]],
  ] },
};

export type MenuItem = Page & { path: PagePath; href: string };
/** `fees`: whether this person's fictional fees preview is on (lib/fees-preview.ts); nobody else is offered that page. */
export function workspaceMenu(role: Role, query: string, { fees = false }: { fees?: boolean } = {}) {
  const item = (path: PagePath): MenuItem => ({ path, href: `${path}?${query}`, ...menuPages[path] });
  const offered = (path: PagePath) => path !== "/fees" || fees;
  return { dock: menus[role].dock.map(item), groups: menus[role].groups.map(([name, pages]) => ({ name, items: pages.filter(offered).map(item) })) };
}
