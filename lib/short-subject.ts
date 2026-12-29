// A subject as students say it, for places too small for "Programming Fundamentals and Computational Thinking Laboratory".
/** As long as "Innovation and Design Thinking": two or three short lines in the narrowest place. */
const ROOM = 30;
const small = /(?:[\s,&:;(-]|\b(?:of|for|and|in|to|the|with|on|by|using))+$/i;

/** Words are only ever left out at the end, never cut; what is a lab stays one ("Programming Fundamentals Lab"). */
export function shortSubject(course: string) {
  const name = course.replace(/\blaboratory\b/gi, "Lab");
  if (course.length <= ROOM) return course;
  if (name.length <= ROOM) return name;
  const lab = /\blab\b/i.test(name) ? " Lab" : "", room = ROOM - lab.length, words = lab ? name.replace(/\s*\blab\b/i, "").trim().replace(/^(?:of|for|in)\s+/i, "") : name;
  // First what a joining word brings in, from the end: "for Electrical Engineering", ", Professional Ethics". "and" may join two halves of one name ("Design and …"), so two words have to stay.
  const joins = [...words.matchAll(/\s+(?:for|with|using)\s|\s*[:;(]|\s+-\s|,|\s+(?:and|&)\s/gi)].map(m => [words.slice(0, m.index).trim(), /for|with|using/i.test(m[0])] as const);
  const head = joins.findLast(([left, alone]) => left && left.length <= room && (alone || left.includes(" ")))?.[0];
  if (head) return head.replace(small, "") + lab;
  let cut = words.split(/\s+/);
  while (cut.length > 1 && cut.join(" ").length > room) cut = cut.slice(0, -1);
  return cut.join(" ").replace(small, "") + lab;
}

/** The short names of subjects that are shown together. Two that would read the same keep their whole names. `code`: where hardly a word fits, a long
 * name gives way to the code or short name the college entered for the subject. */
export function shortNames(subjects: readonly { course: string; code?: string | null }[]): (course: string) => string {
  const all = new Map(subjects.map(s => [s.course, s.course.length > ROOM && s.code || shortSubject(s.course)])), times = new Map<string, number>();
  for (const short of all.values()) times.set(short, (times.get(short) ?? 0) + 1);
  return course => { const short = all.get(course); return short && times.get(short) === 1 ? short : course; };
}
/** The same inside a sentence: "Attend the next 2 … classes". */
export function shortWords(text: string, courses: readonly string[]) {
  const short = shortNames(courses.map(course => ({ course })));
  return [...new Set(courses)].sort((a, b) => b.length - a.length).reduce((said, course) => said.replaceAll(course, () => short(course)), text);
}
