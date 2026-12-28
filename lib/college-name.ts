const small = new Set(["of", "and", "the", "for", "in", "at", "&"]);

/** A college's name for the narrow bar of a phone, where two short lines fit: whole when it is short; else the part before "·", "," or "("; else the
 * first letters of its words, as its students say it. Never a word cut in half. */
export function shortCollegeName(name: string): string {
  const fits = (text: string) => text.length <= 36 && text.split(/\s+/).every(word => word.length <= 18), whole = name.trim().replace(/\s+/g, " ");
  const first = whole.split(/\s*[·,(|]\s*|\s+[-–]\s+/)[0] || whole;
  if (fits(first)) return first;
  const letters = first.split(/[\s-]+/).filter(word => word && !small.has(word.toLowerCase())).map(word => [...word][0].toUpperCase()).join("");
  return letters.length > 1 ? letters : first;
}
