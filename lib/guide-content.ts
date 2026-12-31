import type { Role } from "./scope";

// ID-017: the words of the first sign-in walkthrough and the Help page, per role. docs/USER_GUIDE.md repeats the Help
// sections; tests/guide.test.ts checks every section title is there.
// target: a part of the Today page (first visible match). menu: a menu page; on a phone it may sit under More.
// A step whose part is not on the screen is skipped.
export type TourStep = { title: string; text: string; target?: string; menu?: string };
export type HelpSection = { title: string; steps: string[] };

export const roleNames: Record<Role, string> = {
  student: "Student", faculty: "Teacher", hod: "Head of department", admin: "College office", principal: "Principal",
  transport: "Transport office", driver: "Driver",
};

const helpStep: TourStep = { title: "Help is always here", text: "The question mark at the top of every page opens your guide. You can take this tour again from there.", target: ".app-top a[href^='/help']" };

const mainStep = (text: string): TourStep => ({ title: "What to do now", text, target: "[aria-labelledby='home-main']" });
const needsStep = (text: string): TourStep => ({ title: "What needs you", text, target: "[aria-labelledby='home-needs']" });
const restStep: TourStep = { title: "Everything else", text: "Every other page is here, in a few groups. Or press Ask or search at the top and say what you want.", target: ".more-trigger, .nx-nav-group" };
const noticesStep: TourStep = { title: "Notices", text: "College news and messages from your teachers and the office.", menu: "/notices" };
const overviewStep: TourStep = { title: "Full overview", text: "Charts, reports and long lists for your role, in parts you open one at a time.", menu: "/overview" };

/** Each step points at a real part of the role's Today page or menu; the text still reads on its own. */
export const tours: Record<Role, TourStep[]> = {
  student: [
    { title: "Welcome to NEXUS", text: "This is your Today page. It shows only what you need now. This short tour points out the main buttons." },
    mainStep("Your class now or your next one, with its time and room. An exam shows here too when it comes first."),
    needsStep("Up to five things, most urgent first: a class you can't miss, work that is due, an exam seat, your bus. Tap one to open it."),
    restStep,
    { title: "Your bus", text: "See where your bus is, when it reaches your stop, and scan your pass when you board.", menu: "/transport" },
    { title: "Timetable", text: "Your whole week of classes and rooms. My attendance there shows each subject.", menu: "/timetable" },
    noticesStep, helpStep,
  ],
  faculty: [
    { title: "Welcome to NEXUS", text: "This is your Today page for teaching. It shows only what you need now." },
    mainStep("The class that still needs attendance, or your next class. One button takes you there."),
    needsStep("Work to mark, students waiting to join and requests to decide. Tap one to open it."),
    { title: "Take attendance", text: "The class you teach now is the big card above. Taught one that is not on the timetable? Record it here.", target: "#attendance-workbench" },
    restStep,
    { title: "Check work", text: "Mark submitted work and publish feedback when it is ready.", menu: "/grading" },
    noticesStep, overviewStep, helpStep,
  ],
  hod: [
    { title: "Welcome to NEXUS", text: "This is your department's Today page. It shows only what waits for you." },
    mainStep("The first thing to decide today, with one button. Below it, how today's classes are going."),
    needsStep("Students waiting to join, classes not marked, leave and other requests. Tap one to open it."),
    restStep, overviewStep,
    { title: "Timetable", text: "Your department's classes by day or week.", menu: "/timetable" },
    noticesStep, helpStep,
  ],
  admin: [
    { title: "Welcome to NEXUS", text: "This is the college office Today page. It shows only what waits for the office." },
    mainStep("The first thing to do today, with one button. Below it, how today's classes are going."),
    needsStep("Students and staff waiting to join, requests and cases. Tap one to open it."),
    restStep, overviewStep,
    { title: "College setup", text: "Departments, classes, subjects and staff roles.", menu: "/admin" },
    { title: "Notices", text: "Write and publish college notices.", menu: "/notices" }, helpStep,
  ],
  principal: [
    { title: "Welcome to NEXUS", text: "This is your college Today page. It shows only what waits for you." },
    mainStep("The first thing to decide today, with one button. Below it, how today's classes are going."),
    needsStep("Requests that waited too long, leave, policies and names to decide. Tap one to open it."),
    restStep, overviewStep, noticesStep, helpStep,
  ],
  transport: [
    { title: "Welcome to NEXUS", text: "This is your transport office Today page. It shows only what you need now." },
    mainStep("Today's buses. If someone presses SOS, it shows here first."),
    needsStep("Bus problems, driver requests and riders who changed bus. Tap one to open it."),
    { title: "Transport", text: "Run routes, buses, drivers and reports.", menu: "/transport" },
    { title: "Cases", text: "Follow reports and problems that need the office.", menu: "/cases" },
    noticesStep, helpStep,
  ],
  driver: [
    { title: "Welcome to NEXUS", text: "This is your NEXUS page on the web. On the bus you use the NEXUS Driver app on the bus phone." },
    mainStep("Your next trip, its bus and the time it leaves."),
    { title: "Transport tools", text: "The bus boarding screen and safety guidance. Use it only when the bus is parked.", menu: "/transport" },
    noticesStep, helpStep,
  ],
};

/** The NEXUS Driver bus-phone app's own tour, in Kannada (the app's first language) and English. Targets are parts of the
 *  driver console; a step without a target is a card in the middle. It is shown only while no trip is running, so SOS is
 *  never covered: the SOS step only says where SOS will be. */
export type PhoneTourStep = { target?: string; kn: { title: string; text: string }; en: { title: string; text: string } };
export const driverPhoneTour: PhoneTourStep[] = [
  { kn: { title: "NEXUS Driver ಗೆ ಸ್ವಾಗತ", text: "ಈ ಆ್ಯಪ್ ನಿಮ್ಮ ಬಸ್ ಸೇವೆಗೆ ಸಹಾಯ ಮಾಡುತ್ತದೆ. ಈ ಚಿಕ್ಕ ಪರಿಚಯ ಮುಖ್ಯ ಬಟನ್‌ಗಳನ್ನು ತೋರಿಸುತ್ತದೆ. ಪ್ರಯಾಣ ನಡೆಯುತ್ತಿರುವಾಗ ಇದು ಕಾಣುವುದಿಲ್ಲ." },
    en: { title: "Welcome to NEXUS Driver", text: "This app helps you run your bus duty. This short tour shows the main buttons. It never opens during a trip." } },
  { target: "[data-driver-tour='language']", kn: { title: "ಕನ್ನಡ ಅಥವಾ ಇಂಗ್ಲಿಷ್", text: "ಇಲ್ಲಿ ಯಾವಾಗ ಬೇಕಾದರೂ ಭಾಷೆ ಬದಲಿಸಿ." },
    en: { title: "Kannada or English", text: "Change the language here at any time." } },
  { target: ".driver-duty", kn: { title: "ಇಂದಿನ ಸೇವೆ", text: "ನಿಮ್ಮ ಬಸ್, ಮಾರ್ಗ ಮತ್ತು ಸೇವೆ ಆರಂಭವಾಗುವ ಸಮಯ." },
    en: { title: "Today’s duty", text: "Your bus, your route and the time your duty starts." } },
  { target: ".driver-check-grid", kn: { title: "ಪ್ರಯಾಣದ ಮುಂಚಿನ ಪರಿಶೀಲನೆ", text: "ಪ್ರತಿ ಅಂಶವನ್ನು ಸರಿ ಅಥವಾ ಸಮಸ್ಯೆ ಎಂದು ಗುರುತಿಸಿ. ನಂತರ ಪರಿಶೀಲನೆ ಉಳಿಸಿ ಆರಿಸಿ." },
    en: { title: "Pre-trip check", text: "Mark each item OK or Not OK. Then choose Send check." } },
  { target: ".driver-go", kn: { title: "ಪ್ರಯಾಣ ಆರಂಭಿಸಿ", text: "ಈ ದೊಡ್ಡ ಬಟನ್ ಮೊದಲು ಪರಿಶೀಲನೆಯನ್ನು ತೆರೆಯುತ್ತದೆ. ಪರಿಶೀಲನೆ ಕಳುಹಿಸಿದ ನಂತರ ಇದೇ ಬಟನ್ ಪ್ರಯಾಣ ಆರಂಭಿಸುತ್ತದೆ." },
    en: { title: "Start trip", text: "This big button first opens the pre-trip check. After the check is sent, the same button starts the trip." } },
  { kn: { title: "ತುರ್ತು ಸಮಯದಲ್ಲಿ SOS", text: "ಪ್ರಯಾಣದಲ್ಲಿ ಕೆಂಪು SOS ಬಟನ್ ಪರದೆಯ ಕೆಳಗೆ ಇರುತ್ತದೆ. ಸಾರಿಗೆ ಕಚೇರಿಗೆ ತಿಳಿಸಲು ಅದನ್ನು 2 ಸೆಕೆಂಡ್ ಹಿಡಿಯಿರಿ. ಬಸ್ ಚಲಿಸುವಾಗ ಇತರ ಬಟನ್‌ಗಳು ಲಾಕ್ ಆಗುತ್ತವೆ." },
    en: { title: "SOS in an emergency", text: "On a trip, a red SOS button stays at the bottom of the screen. Hold it for 2 seconds to alert the transport office. Other buttons lock while the bus moves." } },
  { target: "[data-driver-tour='records']", kn: { title: "ನನ್ನ ದಾಖಲೆಗಳು", text: "ನಿಮ್ಮ ಪ್ರಯಾಣಗಳು, ವರದಿಗಳು ಮತ್ತು ದಾಖಲೆಗಳ ದಿನಾಂಕಗಳು." },
    en: { title: "My records", text: "Your trips, reports and document dates." } },
  { target: "[data-driver-tour='leave']", kn: { title: "ರಜೆ ಅಥವಾ ಪಾಳಿ ಬದಲಾವಣೆ", text: "ರಜೆ ಅಥವಾ ಬದಲಿ ಚಾಲಕರೊಂದಿಗೆ ಬದಲಾವಣೆಗಾಗಿ ಕಚೇರಿಯನ್ನು ಕೇಳಿ." },
    en: { title: "Leave or swap", text: "Ask the office for leave or a swap with the backup driver." } },
  { target: "[data-driver-tour='lock']", kn: { title: "ಫೋನ್ ಲಾಕ್ ಮಾಡಿ", text: "ಕೆಲಸ ಮುಗಿದಾಗ ಫೋನ್ ಲಾಕ್ ಮಾಡಿ. ಪೂರ್ಣ ಮಾರ್ಗದರ್ಶಿ NEXUS ವೆಬ್ ಪುಟದ Help ನಲ್ಲಿ ಇದೆ." },
    en: { title: "Lock this phone", text: "Lock the phone when you finish. Help on the NEXUS web page has the full guide." } },
];

export const help: Record<Role, HelpSection[]> = {
  student: [
    { title: "See your classes", steps: ["Open Today. The card at the top shows your next class, its time and its room.", "Open Timetable in the menu to see the whole week.", "Tap a class to see its details and any room change."] },
    { title: "Send an assignment", steps: ["On Today, tap the assignment under What needs you, or open My assignments in the menu.", "Read the instructions and the deadline.", "Write your answer and choose Submit assignment before the deadline."] },
    { title: "Check your attendance", steps: ["Today tells you when you can't miss a class, or how many classes bring you back.", "Open Timetable, then My attendance, to see each subject.", "It tells you how many classes you need to reach the target.", "My academics in the menu shows attendance, marks, work and exams for every subject together."] },
    { title: "See marks and feedback", steps: ["Marks and feedback show after your teacher publishes them.", "Open the assignment from Today when it is new, or open Assessment history in the menu."] },
    { title: "Say how a course is going", steps: ["Open Course feedback in the menu when you get the alert.", "Tap one answer for each question, then choose Save my answers.", "You can change it until the round closes. Your name is not kept with it."] },
    { title: "Ask the office for a letter", steps: ["Open Service requests in the menu.", "Fill in Make a request and choose Submit request.", "Come back to the same page to see if it is ready."] },
    { title: "Notices, clubs and settings", steps: ["Open Notices for college news.", "Open CLUBVERSE to find clubs and events.", "Open Settings for bigger text and phone alerts."] },
  ],
  faculty: [
    { title: "Take attendance", steps: ["Tap Take attendance and choose the class if you are asked.", "Everyone starts as present. Tap who is absent, or type their roll numbers.", "Choose Review, check the numbers and names, then save.", "To fix a mistake, open the same class and choose Correct a mark, or change it in Correct recorded attendance."] },
    { title: "Make and publish an assignment", steps: ["Open Full overview in the menu, then Work to check, and your assignments. Fill in Create assignment: course, title, instructions, deadline and marks.", "Choose Create draft.", "Open the draft and choose Publish assignment. Students see it only then."] },
    { title: "Mark work and publish feedback", steps: ["Open Check work in the menu.", "Open a submission, give marks and feedback, and choose Save grade draft.", "Choose Publish feedback when you are ready. Students see marks only after this."] },
    { title: "See your timetable", steps: ["Open Timetable in the menu.", "Switch between Day view and Week view.", "Open a class to see its room and students."] },
    { title: "Approve new students", steps: ["Open Student approvals in the menu.", "Check the name and USN, then choose Approve beside the student.", "Approved the wrong person? Choose Undo within 10 minutes."] },
    { title: "Notices and AURA", steps: ["Open Notices for college news.", "Open AURA in the menu to ask about your schedule or marking queue."] },
  ],
  hod: [
    { title: "Check your department", steps: ["Open Today. The card at the top is the first thing to decide.", "Open Full overview in the menu for the counts: teachers, classes, work to mark and classes without attendance."] },
    { title: "Approve new students", steps: ["Open Student approvals in the menu.", "Check each name and USN against the class list.", "Approve the right ones, or reject with a reason."] },
    { title: "Decide attendance exceptions", steps: ["Open Attendance exceptions in the menu.", "Read each request and record your decision."] },
    { title: "Approve course plans", steps: ["Open Full overview in the menu, then Course plans.", "Open a plan waiting for you and record your decision.", "The table shows how much of each plan is taught."] },
    { title: "Choose who teaches what", steps: ["Open Class subjects in the menu and pick a class.", "Tick the teachers on each subject and choose Save teachers.", "Teachers from other classes are listed after the class's own."] },
    { title: "Move a class to the next semester", steps: ["Open Class subjects in the menu and choose Move to the next semester.", "Fill in the dates, the new subjects and the students who do not go on.", "Read what will change, then confirm. The old term's marks and exams stay open."] },
    { title: "Ask students how courses are going", steps: ["Open Course feedback in the menu.", "Tick a class or its courses, choose the last day, then Open the round.", "Read the answers there after the last day, if at least 8 students answered."] },
    { title: "Watch sections", steps: ["Open Full overview in the menu, then Classes and class lists.", "Sections below their target have a tag."] },
  ],
  admin: [
    { title: "Handle requests", steps: ["Open Service requests in the menu, or tap the requests on Today.", "Open a request and choose Start review.", "Choose Record outcome when it is done."] },
    { title: "Set up courses and people", steps: ["Open College setup in the menu.", "Add departments, classes and staff roles there. Subjects and their teachers go on Class subjects.", "Use the roster import to add many teachers or students from a sheet."] },
    { title: "Move a class to the next semester", steps: ["Open Class subjects in the menu and choose Move to the next semester.", "Fill in the dates, the new subjects and the students who do not go on.", "Read what will change, then confirm. The old term's marks and exams stay open."] },
    { title: "Publish a notice", steps: ["Open Notices in the menu.", "Choose Write a notice, say who should read it, and choose Post notice.", "Something wrong? Choose Withdraw notice on it. To keep a notice back, open More choices and tick Save as a draft."] },
    { title: "Check who changed what", steps: ["Open Audit log in the menu.", "Filter by area or date. It shows who acted and when, not the record itself."] },
    { title: "Help your staff", steps: ["Every person has Help at the top of every page, with their own guide.", "Below you can read the guide for every role."] },
  ],
  principal: [
    { title: "See the college at a glance", steps: ["Open Today for what waits for you, and Full overview in the menu for key counts."] },
    { title: "Follow escalated requests", steps: ["Open Full overview in the menu, then Requests that waited too long.", "The office still makes each decision. You can follow its progress."] },
    { title: "Compare departments", steps: ["Open Full overview in the menu, then Departments and classes.", "Pick a start and end date to see each department."] },
    { title: "Reports and planning", steps: ["Open Cohort indicators for progress by year.", "Open Decision simulation to try a change before you decide."] },
  ],
  transport: [
    { title: "Run routes and buses", steps: ["Open Transport in the menu.", "Manage routes, stops, buses and drivers there."] },
    { title: "Follow problems", steps: ["Open Cases in the menu for reports that need the office."] },
    { title: "Read notices", steps: ["Open Notices in the menu for college news."] },
  ],
  driver: [
    { title: "Sign in on the bus phone", steps: ["Open the NEXUS Driver app on the bus phone.", "The first time, type the office enrollment code and choose Bind phone.", "Then type your four-digit PIN and choose Unlock.", "The first time you unlock, a short tour shows the main buttons. It never opens during a trip.", "Choose Lock this phone when you finish."] },
    { title: "Before the trip", steps: ["Choose Check the bus first to open the Pre-trip check.", "Mark each item OK or Not OK, choose Send check, then Start trip."] },
    { title: "During the trip", steps: ["The big Reached button shows the next stop. Tap it when the bus gets there.", "Use Report a problem for a delay, traffic, a breakdown or an accident.", "Hold SOS only in an emergency, or open Emergency and call the transport office."] },
    { title: "End the trip", steps: ["Choose End trip, then Yes, end trip.", "Add the odometer reading if you have it, and any problems."] },
    { title: "Ask for leave or a swap", steps: ["Open More, then Leave or swap.", "Pick the date, choose Leave or Swap with backup driver, and choose Send to office."] },
    { title: "On the web", steps: ["Open Transport in the menu for the bus boarding screen.", "Use it only when the bus is parked."] },
  ],
};

/** Other roles' guides that help this role: the office sees every role, a department head sees teachers and students. */
export const otherGuides: Record<Role, Role[]> = {
  admin: ["student", "faculty", "hod", "principal", "transport", "driver"], hod: ["faculty", "student"], principal: ["hod", "faculty", "student"],
  transport: ["driver"], faculty: ["student"], student: [], driver: [],
};
