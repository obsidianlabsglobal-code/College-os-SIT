import { exams } from "../exams";
import { nextClass, timetable } from "../academic-day";
import { studentAttendancePlans, teacherInsights } from "../attendance-insights";
import { attendancePercentage } from "../attendance-math";
import { attendanceAnswer } from "../aura/attendance-answer";
import { ownClass } from "../home-staff";
import { dayWriter, plusDays } from "./dates";
import { localeDateFormat } from "../locale-format";
import { loans } from "../operations";
import type { Scope } from "../scope";
import { myBus } from "../transport/bus-list";
import { riderStop } from "../home-bus";
import { mergeLive, type RailStop } from "../transport/bus-list-sheet";
import { pickupLine, updatedLine } from "../transport/bus-view";
import { howToAnswer } from "./how-to";
import { isSection, moreAnswers } from "./more-answers";
import { standingAnswers } from "./standing-answers";
import type { Choice } from "./understand";
import { daysSaid } from "./slots";
import { yesNo } from "./yes-no";

// Answers College OS already works out, read through the same functions as the page each one links to, so the two cannot disagree and
// nobody sees more here than there. Nothing is stored.
export type Answer = { title: string; summary: string; items: { title: string; detail: string }[]; source: string; notes: string[]; link: { label: string; path: string };
  /** The college's own day (YYYY-MM-DD) of the first thing in the summary, so that "how many days" can be counted from it. */ on?: string };
export type Setting = { timezone: string; today: string; now: Date; words: string; subjects: string[] };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;

/** The answer, with the days to go in front when that was asked. They are counted from the same date the summary names. */
export async function answerFor(scope: Scope, choice: Choice, at: Setting): Promise<Answer | null> {
  const found = await answer(scope, choice, at);
  if (!found?.on || !daysSaid(at.words)) return found;
  const n = Math.round((Date.parse(found.on) - Date.parse(at.today)) / 86_400_000);
  return { ...found, summary: `${n > 0 ? `${plural(n, "day")} to go` : n ? `${plural(-n, "day")} ago` : "Today"}. ${found.summary}` };
}
async function answer(scope: Scope, choice: Choice, at: Setting): Promise<Answer | null> {
  const { day: dayText, moment, localDay } = dayWriter(at.today, at.timezone), long = { format: moment };
  const about = <T extends { course: string }>(rows: T[]) => at.subjects.length ? rows.filter(r => at.subjects.includes(r.course)) : rows;
  const none = { items: [], notes: [] as string[] };
  switch (choice.key) {
    case "answer:howto": return howToAnswer(choice.details.topic ?? "", scope.role);
    case "answer:miss": {
      const a = await attendanceAnswer(scope, "", choice.details.ask ? `${choice.details.ask}${at.subjects.length === 1 ? ` in ${at.subjects[0]}` : ""}` : at.words, at.now);
      return { title: /^(?:Yes|No)[.,] /.test(a.summary) ? "Can you still reach it?" : "Your attendance if you miss class", summary: a.summary, items: a.items.slice(0, 6).map(({ title, detail }) => ({ title, detail })), source: a.source, notes: a.notes,
        link: { label: "Open My academics", path: "/academics" } };
    }
    case "answer:classes_left": {
      const rows = about(await studentAttendancePlans(scope)), known = rows.filter(r => r.remaining !== null), total = known.reduce((n, r) => n + r.remaining!, 0);
      return { title: "Classes left this semester", source: "Your published timetable", link: { label: "Open My academics", path: "/academics" }, notes: known.length && known.length < rows.length ? ["Some subjects are left out: their timetable is not published to the end of the semester."] : [],
        summary: !known.length ? "The timetable is not published to the end of the semester yet, so the classes left can't be counted." : `${plural(total, "class")} left this semester${known.length === 1 ? ` in ${known[0].course}` : ""}.`, items: known.length > 1 ? known.map(r => ({ title: r.course, detail: `${r.remaining} left` })) : [] };
    }
    case "answer:attendance": {
      const rows = about(await studentAttendancePlans(scope)), present = rows.reduce((n, r) => n + r.present, 0), counted = rows.reduce((n, r) => n + r.counted, 0);
      // "Which subject has my lowest attendance": that subject first, by the same figures as the list.
      const asked = /\b(lowest|least|worst|highest|most|best)\b/i.exec(at.words)?.[1].toLowerCase(), ranked = rows.filter(r => r.counted).sort((a, b) => a.present / a.counted - b.present / b.counted), edge = asked && ranked.length > 1 ? /highest|most|best/.test(asked) ? ranked.at(-1) : ranked[0] : undefined;
      if (edge) return { title: "Your attendance", source: "Your recorded attendance and the exam attendance rule", link: { label: "Open My academics", path: "/academics" }, notes: ["Classes your teacher hasn't marked yet are not in these numbers."],
        summary: `${/highest|most|best/.test(asked!) ? "Highest" : "Lowest"}: ${edge.course}, ${edge.present} of ${plural(edge.counted, "class")}, ${attendancePercentage(edge.present, edge.counted)}%.`, items: ranked.slice(0, 10).map(r => ({ title: r.course, detail: `${r.present} of ${r.counted}, ${attendancePercentage(r.present, r.counted)}%` })) };
      const limit = /\b(below|under|less|above|over|more|kam|neeche)\b.*?\b(\d{2,3})\b|\b(\d{2,3})\b.*?\b(below|under|less|above|over|more|kam|neeche)\b/i.exec(at.words);
      if (limit && counted) {
        const line = Number(limit[2] ?? limit[3]), over = /above|over|more/i.test(limit[1] ?? limit[4]), hit = ranked.filter(r => over ? r.present * 100 >= line * r.counted : r.present * 100 < line * r.counted);
        const side = over ? "at or above" : "below", asks = /^(?:is|am|do|does|are|have)\b/i.test(at.words), one = asks && rows.length === 1 ? yesNo(at.words, "Your attendance", `Is your ${rows[0].course} attendance ${side} ${line}%?`, hit.length > 0, `${rows[0].course} is at ${attendancePercentage(present, counted)}%.`) : null;
        return { title: "Your attendance", source: "Your recorded attendance and the exam attendance rule", link: { label: "Open My academics", path: "/academics" }, notes: ["Classes your teacher hasn't marked yet are not in these numbers."],
          summary: asks ? `${hit.length} of ${plural(ranked.length, "subject")} ${hit.length === 1 ? "is" : "are"} ${side} ${line}%. All together you are at ${attendancePercentage(present, counted)}%.`
            : hit.length ? `${plural(hit.length, "subject")} ${side} ${line}%: ${hit.map(r => `${r.course} ${attendancePercentage(r.present, r.counted)}%`).join(", ")}.` : `No subject of yours is ${side} ${line}%.`, ...one,
          items: ranked.slice(0, 10).map(r => ({ title: r.course, detail: `${r.present} of ${r.counted}, ${attendancePercentage(r.present, r.counted)}%` })) };
      }
      if (/\b(absent|missed|skipped|bunked|(?:miss|bunk|skip) (?:kiya|kiye|madid\w+|ho gaya|hua))\b/i.test(at.words) && counted) return { title: "Classes you missed", source: "Your recorded attendance", link: { label: "Open My academics", path: "/academics" }, notes: ["Classes your teacher hasn't marked yet are not in these numbers."],
        summary: `You missed ${counted - present} of ${plural(counted, "class")}${rows.length === 1 ? ` in ${rows[0].course}` : ""}.`, items: rows.length === 1 ? [] : rows.filter(r => r.counted).sort((a, b) => b.counted - b.present - a.counted + a.present).slice(0, 10).map(r => ({ title: r.course, detail: `${r.counted - r.present} of ${r.counted} missed` })) };
      return { title: "Your attendance", source: "Your recorded attendance and the exam attendance rule", link: { label: "Open My academics", path: "/academics" }, notes: counted ? ["Classes your teacher hasn't marked yet are not in these numbers."] : [],
        summary: !rows.length ? "You are not on any subject yet, so there is no attendance to show." : !counted ? "No attendance has been recorded yet."
          : rows.length === 1 ? `${rows[0].course}: ${present} of ${plural(counted, "class")}, ${attendancePercentage(present, counted)}%.` : at.subjects.length ? `${rows.map(r => `${r.course} ${r.counted ? `${attendancePercentage(r.present, r.counted)}%` : "not counted yet"}`).join(", ")}.` : `${present} of ${plural(counted, "class")} across your subjects, ${attendancePercentage(present, counted)}%.`,
        items: counted ? [...rows].sort((a, b) => (a.counted ? a.present / a.counted : 2) - (b.counted ? b.present / b.counted : 2) || a.course.localeCompare(b.course)).slice(0, 10)
          .map(r => ({ title: r.course, detail: r.counted ? `${r.present} of ${r.counted}, ${attendancePercentage(r.present, r.counted)}%${r.minimum === null ? "" : `. ${r.minimum}% needed`}` : "No classes counted yet" })) : [] };
    }
    case "answer:next_exam": {
      const link = { label: "Open Examinations", path: "/exams" }, source = "Published exam sittings", { date: day, test } = choice.details, every = about(await exams(scope)).filter(e => !test || e.title.match(/\d+/g)?.includes(test)), coming = every.filter(e => e.state === "published" && e.finish > at.now);
      const rows = coming.slice(0, 3), [first] = rows, named = at.subjects.length ? ` of ${at.subjects.join(" or ")}` : "";
      // "Was it cancelled" and "was it moved" are two questions: a yes to one is never given for the other.
      const about_ = /\b(cancell?ed|called off)\b/i.test(at.words) ? "cancelled" : /\b(postponed|preponed|moved|rescheduled|changed|shifted)\b/i.test(at.words) ? "changed" : null;
      if (about_) {
        const those = every.filter(e => day ? localDay(e.start) === day : e.finish > at.now), off = those.filter(e => e.state === "cancelled"), moved = those.filter(e => e.state === "published" && e.change_reason), hit = about_ === "cancelled" ? off : moved, near = about_ === "cancelled" ? moved : off;
        const tell = (e: typeof those[number]) => `${e.course}, ${long.format(e.start)}${e.state === "cancelled" ? ", is cancelled" : ""}${e.change_reason ? `${e.state === "cancelled" ? "" : ", changed"}: ${e.change_reason.replace(/[.\s]+$/, "")}` : ""}.`;
        const which = `${named}${day ? ` on ${dayText(day)}` : ""}`;
        return { ...yesNo(at.words, about_ === "cancelled" ? "Cancelled exams" : "Changed exams", `Is an exam${which} ${about_}?`, hit.length > 0, hit.length ? tell(hit[0]) : `No exam${which} is ${about_}.${near.length ? ` But ${tell(near[0])}` : ""}`), source, link,
          items: hit.slice(1, 5).map(e => ({ title: e.course, detail: long.format(e.start) })), notes: first && (hit.length || !near.length) ? [`Your next exam is ${first.course}, ${long.format(first.start)}.`] : [] };
      }
      // "Is there an exam today": yes with the sitting, or no, and the next one beside it. A test in class and a semester exam are not the same.
      if (day) {
        const when = day === at.today ? "today" : day === plusDays(at.today, 1) ? "tomorrow" : day === plusDays(at.today, -1) ? "yesterday" : `on ${dayText(day)}`, all = every.filter(e => e.state === "published" && localDay(e.start) === day);
        const kind = /\b(ia|cie|internals?)\b/i.test(at.words) ? "internal" : /\b(see|semester exams?|sem exams?|final exams?|external)\b/i.test(at.words) ? "external" : null, held = kind ? all.filter(e => e.kind === kind) : all, name = { internal: "internal test", external: "semester exam" }, line = (e: typeof all[number]) => `${e.course}, ${long.format(e.start)}, ${e.room}.`;
        return { title: `Exams ${when}`, source, link, ...held.length ? yesNo(at.words, `Exams ${when}`, `${day < at.today ? "Was" : "Is"} there ${kind ? `${kind === "internal" ? "an" : "a"} ${name[kind]}` : "an exam"}${named} ${when}?`, true, line(held[0])) : { summary: `No ${kind ? name[kind] : "exam"}${named} ${day < at.today ? "was" : "is"} published for you ${when}.${all.length ? ` But there is ${all[0].kind === "internal" ? "an internal test" : "a semester exam"}: ${line(all[0])}` : ""}` },
          items: held.slice(1, 6).map(e => ({ title: e.course, detail: `${long.format(e.start)}, ${e.room}` })), notes: held.length || all.length || !first ? [] : [`Your next exam is ${first.course}, ${long.format(first.start)}.`] };
      }
      if (/\b(this|next|coming) month\b/i.test(at.words)) {
        const next = !/\bthis month\b/i.test(at.words), [y, m] = at.today.split("-").map(Number), month = new Date(Date.UTC(y, m - (next ? 0 : 1), 1)).toISOString().slice(0, 7), then = coming.filter(e => localDay(e.start).startsWith(month)), when = next ? "next month" : "this month";
        return { title: `Exams ${when}`, source, link, summary: then.length ? `${plural(then.length, "exam")} ${when}. The first: ${then[0].course}, ${long.format(then[0].start)}, ${then[0].room}.` : `No exam${named} is published for you ${when}.`, items: then.slice(1, 8).map(e => ({ title: e.course, detail: `${long.format(e.start)}, ${e.room}` })), notes: !then.length && first ? [`Your next exam is ${first.course}, ${long.format(first.start)}.`] : [] };
      }
      if (/\bthis week\b|\bweek\b/i.test(at.words)) { const end = plusDays(at.today, 7), soon = coming.filter(e => localDay(e.start) <= end); if (!soon.length) return { title: "Exams in the next 7 days", summary: "No exam is published for you in the next 7 days.", source, link, items: [], notes: first ? [`Your next exam is ${first.course}, ${long.format(first.start)}.`] : [] }; }
      if (!first && test) return { title: "Your next exam", summary: `No date is published for test ${test}${at.subjects.length ? ` in ${at.subjects.join(" or ")}` : ""} yet.`, source, link, ...none };
      if (!first) return { title: "Your next exam", summary: at.subjects.length ? `No exam of ${at.subjects.join(" or ")} is published yet.` : "No exam is published for you yet.", source, link, ...none };
      return { title: "Your next exam", on: localDay(first.start), summary: `${first.course}, ${long.format(first.start)}, ${first.room}.`, source, link, notes: first.change_reason ? [`Changed: ${first.change_reason}`] : [],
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
      const now = /\b(now|abhi|iga|eega)\b/i.test(at.words) && row.start > at.now;
      return { title: row.start <= at.now ? "Your class now" : "Your next class", summary: `${now ? `No ${lab ? "lab" : at.subjects.length ? `${at.subjects.join(" or ")} class` : "class"} now. The next one: ` : ""}${row.course}, ${long.format(row.start)}, ${row.room}.`, source, link: { label: "Open this class", path: `/timetable?session=${row.id}#class-details` }, ...none };
    }
    case "answer:bus": {
      const mine = await myBus(scope), link = { label: "Open your bus", path: "/transport" }, source = "The college bus list";
      const picked = mine ? null : await riderStop(scope);
      if (picked) return { title: "Your bus", summary: `Your stop is ${picked.stop}, on ${picked.bus}. ${picked.next ? `The next bus ${picked.next.home ? "home leaves college" : "comes"} ${long.format(picked.next.at)}, the planned time.` : "The office has set no time yet."}`, source: "The stop you chose on the Transport page", link, ...none };
      if (!mine) return { title: "Your bus", summary: "You are not on a bus yet. Choose your bus and stop on the Transport page.", source, link, ...none };
      // The same rail the Transport page shows: the running trip's times where there is one, else the planned ones.
      const planned: RailStop[] = mine.bus.stops.map(s => ({ id: s.id, label: s.label, planned: s.time, expected: null, passed: false, routeStop: s.routeStop }));
      const later = choice.details.date !== undefined && choice.details.date !== at.today, live = !later && mine.live?.stops.length ? mine.live : null, stops = live ? mergeLive(planned, live.stops) : planned;
      const isLive = Boolean(live), line = mine.removed ? "Your stop is no longer on the bus list. Choose another on the Transport page." : pickupLine(stops, mine.stop, isLive, "Your", Boolean(mine.evening));
      return { title: `Your bus, ${mine.bus.code}`, summary: line ?? "Choose your stop to see its time.", source, link, notes: isLive ? [updatedLine(true, live!.updatedAt, at.now.getTime())] : [later ? "This is the planned time." : "This is the planned time. The bus is not being tracked now."],
        items: [{ title: "Bus", detail: [mine.bus.code, mine.bus.area].filter(Boolean).join(", ") }] };
    }
    case "answer:library_due": {
      const rows = (await loans(scope)).filter(l => !l.returned_at), link = { label: "Open your loans", path: "/facilities#loans-title" }, source = "The library's loan records";
      return { title: "Your library books", ...!rows.some(l => l.overdue) && rows[0] ? { on: rows[0].due_on } : {}, source, link, notes: [...rows.some(l => l.renewable) ? ["You can renew a book once on the loans page while nobody is waiting for it."] : [], .../\b(fine|penalty)\b/i.test(at.words) ? ["No fine amount is kept here. Ask the library desk."] : []],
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
  return await standingAnswers(scope, choice, at) ?? moreAnswers(scope, choice, at);
}
