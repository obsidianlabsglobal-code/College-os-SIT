const titles = new Set(["dr", "prof", "professor", "mr", "mrs", "ms", "miss", "smt", "shri", "shree", "er", "rev", "capt", "lt", "col", "maj"]);
/** Before a name these can be a title or the name itself ("Sri Lakshmi"), or a short form of one ("Md. Arif"): nobody can tell from outside. */
const unclear = new Set(["sri", "md", "mohd", "kum"]);
const plain = (word: string) => word.replace(/\./g, "").toLowerCase();

/** What to call somebody: their first name, without a title or initials around it ("Dr. K. Venkatesh Murthy" is Venkatesh). Where the name does not show
 * which word that is ("Dr. K. Suresh", "Mrs. Sharma", "Rao, Asha"), the whole name, because the wrong half of a name is worse than all of it. */
export function firstName(full: string) {
  const name = full.trim().replace(/\s+/g, " ");
  // "Dr.Ravi" and "K.R.Suresh" are written without a space; a degree behind a comma or in brackets is not part of the name.
  const [own, ...behind] = name.split(/\s*[,(]\s*/), degree = /^(ph\.?\s?d|m\.?\s?tech|b\.?\s?tech|m\.?\s?e|b\.?\s?e|m\.?\s?sc|m\.?\s?phil|mba|mca)\b/i;
  const words = own.split(/ |(?<=\.)(?=\S)/), small = words.some(word => /\p{Ll}/u.test(word));
  const initial = (word: string) => /^\p{L}\.?$/u.test(word) || small && /^\p{Lu}{2,3}$/u.test(word);
  const from = words.findIndex(word => !titles.has(plain(word)) && !initial(word)), first = words[from];
  if (!first || first.endsWith(".") || unclear.has(plain(first)) || behind.some(part => !degree.test(part))) return name;
  // A title or initials in front of one single word: it may be the family's name.
  return from > 0 && words.length === from + 1 ? name : first;
}
