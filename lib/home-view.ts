import type { DayLine } from "./home-day";
import type { HomeItem } from "./home-prompts";

// What every role's home shows, in the same order: one main thing, then at most five lines that need the person (a teacher: three, a student: two).
// Each role has one function that builds this from its own records (lib/home-student.ts, lib/home-staff.ts); app/home draws it.
export type HomeAction = { label: string; href: string };
export type HomeMain = { /** Two or three words above the title: "Now", "Next class". */ eyebrow: string; live?: boolean; title: string; detail: string; /** The subject it is about: its colour warms the card. */ subject?: string;
  /** A student's own answer to "can I miss it". */ verdict?: { text: string; tone: "ok" | "warn" | "plain" }; /** Where the same is said of every subject. */ verdictHref?: string;
  /** For a phone, whose list of the next classes is then empty: "Last class today". */ then?: string; /** One more plain line, and the same with the whole name of its subject. */ note?: string; fullNote?: string; action?: HomeAction; second?: HomeAction };
/** `value` is the answer ("7:25 AM", "₹45,000"), `what` says of what ("Bus from Fern Square", "Fees due 15 Jan"). */
export type HomeFact = { key: "bus" | "fees" | "mark" | "request"; value: string; what: string; /** `what` with the whole name of its subject. */ full?: string; href: string; /** It should be looked at soon. */ soon?: boolean };
/** The day in numbers, for those who look after many classes or buses. The parts add up to the whole day. */
export type HomeFigure = { label: string; value: number; tone: "done" | "open" | "ahead" | "off" };
export type HomeView = { main: HomeMain; items: HomeItem[]; more: { count: number; href: string } | null;
  /** The classes of the day with the present moment on it (student, teacher). */ day?: DayLine | null;
  /** Instead of it, for leaders and the transport office. */ figures?: HomeFigure[]; /** What the figures count: "Classes today". */ figuresTitle?: string;
  /** What a student asks every day, one short fact each: the next bus, money due, the latest mark, the last request. Only what has a value. */ facts?: HomeFact[];
  /** Said in place of the list when nothing needs the person; empty when the main card already says so. */ calm: string;
  /** What could not be read just now ("your bus"): the screen says so, and then never that nothing is waiting. */ missing?: string[] };

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
