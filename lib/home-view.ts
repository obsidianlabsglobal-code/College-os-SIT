import type { HomeItem } from "./home-prompts";

// What every role's home shows, in the same order: one main thing, then at most five lines that need the person, then the menu's groups.
// Each role has one function that builds this from its own records (lib/home-student.ts, lib/home-staff.ts); app/home draws it.
export type HomeAction = { label: string; href: string };
export type HomeMain = { /** Two or three words above the title: "Now", "Next class". */ eyebrow: string; live?: boolean; title: string; detail: string;
  /** One more plain line, for example what comes after. */ note?: string; action?: HomeAction; second?: HomeAction };
export type HomeView = { main: HomeMain; items: HomeItem[]; more: { count: number; href: string } | null;
  /** Said in place of the list when nothing needs the person; empty when the main card already says so. */ calm: string;
  /** What could not be read just now ("your bus"): the screen says so, and then never that nothing is waiting. */ missing?: string[] };

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
