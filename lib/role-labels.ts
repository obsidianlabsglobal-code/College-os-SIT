import type { Scope } from "./scope";

/** What each role is called on screen and in letters. */
export const roleLabels = {
  student: "Student",
  faculty: "Faculty",
  hod: "Department head",
  admin: "College office",
  principal: "Principal",
  transport: "Transport office",
  driver: "Driver",
} satisfies Record<Scope["role"], string>;
