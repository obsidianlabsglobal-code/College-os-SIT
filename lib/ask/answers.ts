import { exams } from "../exams";
import { nextClass, timetable } from "../academic-day";
import { studentAttendancePlans, teacherInsights } from "../attendance-insights";
import { attendancePercentage } from "../attendance-math";
import { attendanceAnswer } from "../aura/attendance-answer";
import { ownClass } from "../home-staff";
import { localeDateFormat } from "../locale-format";
import { loans } from "../operations";
import type { Scope } from "../scope";
import { myBus } from "../transport/bus-list";
import { chosenStop } from "../transport/catalog";
import { mergeLive, type RailStop } from "../transport/bus-list-sheet";
import { pickupLine, updatedLine } from "../transport/bus-view";
import { isSection, moreAnswers } from "./more-answers";
import type { Choice } from "./understand";

// Answers College OS already works out, read through the same functions as the page each one links to, so the two cannot disagree and
// nobody sees more here than there. Nothing is stored.
export type Answer = { title: string; summary: string; items: { title: string; detail: string }[]; source: string; notes: string[]; link: { label: string; path: string } };
export type Setting = { timezone: string; today: string; now: Date; words: string; subjects: string[] };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;

export async function answerFor(scope: Scope, choice: Choice, at: Setting): Promise<Answer | null> {
  const long = localeDateFormat({ timeZone: at.timezone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const date = localeDateFormat({ timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }), dayText = (day: string) => date.format(new Date(`${day}T12:00:00Z`));
  const localDay = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: at.timezone, dateStyle: "short" }).format(d);
  const about = <T extends { course: string }>(rows: T[]) => at.subjects.length ? rows.filter(r => at.subjects.includes(r.course)) : rows;
  const none = { items: [], notes: [] as string[] };
  switch (choice.key) {
    case "answer:miss": {
      const a = await attendanceAnswer(scope, "", at.words, at.now);
      return { title: "Your attendance if you miss class", summary: a.summary, items: a.items.slice(0, 6).map(({ title, detail }) => ({ title, detail })), source: a.source, notes: a.notes,
        link: { label: "Open My academics", path: "/academics" } };
    }
    case "answer:attendance": {
      const rows = about(await studentAttendancePlans(scope)), present = rows.reduce((n, r) => n + r.present, 0), counted = rows.reduce((n, r) => n + r.counted, 0);
      return { title: "Your attendance", source: "Your recorded attendance and the exam attendance rule", link: { label: "Open My academics", path: "/academics" }, notes: counted ? ["Classes your teacher hasn't marked yet are not in these numbers."] : [],
        summary: !rows.length ? "You are not on any subject yet, so there is no attendance to show." : !counted ? "No attendance has been recorded yet."
          : rows.length === 1 ? `${rows[0].course}: ${present} of ${plural(counted, "class")}, ${attendancePercentage(present, counted)}%.` : `${present} of ${plural(counted, "class")} across your subjects, ${attendancePercentage(present, counted)}%.`,
        items: counted ? [...rows].sort((a, b) => (a.counted ? a.present / a.counted : 2) - (b.counted ? b.present / b.counted : 2) || a.course.localeCompare(b.course)).slice(0, 10)
          .map(r => ({ title: r.course, detail: r.counted ? `${r.present} of ${r.counted}, ${attendancePercentage(r.present, r.counted)}%${r.minimum === null ? "" : `. ${r.minimum}% needed`}` : "No classes counted yet" })) : [] };
    }
    case "answer:next_exam": {
      const rows = about((await exams(scope)).filter(e => e.state === "published" && e.finish > at.now)).slice(0, 3), [first] = rows, link = { label: "Open Examinations", path: "/exams" }, source = "Published exam sittings";
      if (!first) return { title: "Your next exam", summary: at.subjects.length ? `No exam of ${at.subjects.join(" or ")} is published yet.` : "No exam is published for you yet.", source, link, ...none };
      return { title: "Your next exam", summary: `${first.course}, ${long.format(first.start)}, ${first.room}.`, source, link, notes: first.change_reason ? [`Changed: ${first.change_reason}`] : [],
        items: rows.slice(1).map(e => ({ title: e.course, detail: `${long.format(e.start)}, ${e.room}` })) };
    }
    case "answer:next_class": {
      const link = { label: "Open Timetable", path: "/timetable" }, source = "Your published timetable", lab = /\b(labs?|laboratory|practicals?)\b/i.test(at.words) && !at.subjects.length;
      // "Next control class" and "next lab" are not simply the next class: the first one that fits, a week ahead.
      const fits = (c: Awaited<ReturnType<typeof timetable>>[number]) => c.state === "published" && c.finish > at.now && (scope.role !== "faculty" || ownClass(scope, c))
        && (lab ? /\b(lab|labs|laboratory|practical)\b/i.test(`${c.course} ${c.room}`) || c.section.includes(" · ") : at.subjects.includes(c.course));
      const row = lab || at.subjects.length ? (await timetable(scope, at.today, 7)).find(fits) : await nextClass(scope);
      if (!row && (lab || at.subjects.length)) return { title: "Your next class", summary: `No ${lab ? "lab" : at.subjects.join(" or ")} class is on your timetable in the next 7 days.`, source, link, ...none };
      if (!row) return { title: "Your next class", summary: "No class is published for you yet.", source, link, ...none };
      return { title: row.start <= at.now ? "Your class now" : "Your next class", summary: `${row.course}, ${long.format(row.start)}, ${row.room}.`, source, link: { label: "Open this class", path: `/timetable?session=${row.id}#class-details` }, ...none };
    }
    case "answer:bus": {
      const mine = await myBus(scope), link = { label: "Open your bus", path: "/transport" }, source = "The college bus list";
      const picked = mine ? null : await chosenStop(scope);
      if (picked) return { title: "Your bus", summary: `Your stop is ${picked.stop}, on ${picked.route}. The Transport page shows the next pickup.`, source: "The stop you chose on the Transport page", link, ...none };
      if (!mine) return { title: "Your bus", summary: "You are not on a bus yet. Choose your bus and stop on the Transport page.", source, link, ...none };
      // The same rail the Transport page shows: the running trip's times where there is one, else the planned ones.
      const planned: RailStop[] = mine.bus.stops.map(s => ({ id: s.id, label: s.label, planned: s.time, expected: null, passed: false, routeStop: s.routeStop }));
      const live = mine.live?.stops.length ? mine.live : null, stops = live ? mergeLive(planned, live.stops) : planned;
      const isLive = Boolean(live), line = mine.removed ? "Your stop is no longer on the bus list. Choose another on the Transport page." : pickupLine(stops, mine.stop, isLive, "Your", Boolean(mine.evening));
      return { title: `Your bus, ${mine.bus.code}`, summary: line ?? "Choose your stop to see its time.", source, link, notes: isLive ? [updatedLine(true, live!.updatedAt, at.now.getTime())] : ["This is the planned time. The bus is not being tracked now."],
        items: [{ title: "Bus", detail: [mine.bus.code, mine.bus.area].filter(Boolean).join(", ") }] };
    }
    case "answer:library_due": {
      const rows = (await loans(scope)).filter(l => !l.returned_at), link = { label: "Open your loans", path: "/facilities#loans-title" }, source = "The library's loan records";
      return { title: "Your library books", source, link, notes: [...rows.some(l => l.renewable) ? ["You can renew a book once on the loans page while nobody is waiting for it."] : [], .../\b(fine|penalty)\b/i.test(at.words) ? ["No fine amount is kept here. Ask the library desk."] : []],
        summary: !rows.length ? "You have nothing from the library or the equipment desk now." : rows.some(l => l.overdue) ? `${plural(rows.filter(l => l.overdue).length, "item")} overdue. Please return ${rows.filter(l => l.overdue).length === 1 ? "it" : "them"}.` : `${rows[0].item} is due ${dayText(rows[0].due_on)}.`,
        items: rows.slice(0, 6).map(l => ({ title: l.item, detail: `${l.overdue ? "Was due" : "Due"} ${dayText(l.due_on)}` })) };
    }
    case "answer:absent_today": {
      const section = choice.details.section, classes = (await teacherInsights(scope)), link = { label: "Open class attendance", path: "/overview#class-attendance" }, source = "The classes you teach";
      const named = section ? classes.filter(c => isSection(c.label.split(" · ").at(-1) ?? "", section)) : classes;
      const title = "Absent today";
      if (section && !named.length) return { title, summary: `No attendance is recorded in a class you teach in ${section.toUpperCase()}.`, source, link, ...none };
      const held = named.flatMap(c => c.sessions.filter(s => localDay(s.held_at) === at.today).map(s => ({ label: c.label, at: s.held_at, absent: c.students.filter(x => c.marks[x.student]?.[s.id] === "absent").map(x => x.name) })));
      if (!held.length) return { title, summary: "You have not marked attendance today, so nobody is listed yet.", source, link: { label: "Take attendance", path: "/attendance" }, ...none };
      const time = localeDateFormat({ timeZone: at.timezone, hour: "numeric", minute: "2-digit" }), total = held.reduce((n, h) => n + h.absent.length, 0);
      return { title, source, link, notes: ["Only classes you have marked today are counted."], summary: total ? `${plural(total, "absence")} in ${plural(held.length, "class")} today.` : `Nobody was absent in the ${plural(held.length, "class")} you marked today.`,
        items: held.slice(0, 8).map(h => ({ title: `${h.label}, ${time.format(h.at)}`, detail: h.absent.length ? h.absent.slice(0, 40).join(", ") + (h.absent.length > 40 ? ` and ${h.absent.length - 40} more` : "") : "Nobody absent" })) };
    }
  }
  return moreAnswers(scope, choice, at);
}
