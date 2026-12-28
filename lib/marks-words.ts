import type { SavedMarks } from "./internal-marks";

/** "1 mark", "12 marks". */
export const marks = (n: number) => `${n} ${n === 1 ? "mark" : "marks"}`;
/** What a save did, with the exact number stored now. */
export function savedWords({ saved, same, kept, conflicts, published }: SavedMarks) {
  const left = conflicts.length;
  return [
    saved ? `Saved ${marks(saved)}.` : same ? `Your ${marks(same)} ${same === 1 ? "was" : "were"} already saved.`  : left ? "Nothing was saved." : "No changes to save.",
    left ? `${marks(left)} not saved, because somebody changed ${left === 1 ? "it" : "them"} after you opened this page. Choose which to keep.` : "",
    kept ? `${kept} empty ${kept === 1 ? "box" : "boxes"} left the saved ${kept === 1 ? "mark" : "marks"} as ${kept === 1 ? "it was" : "they were"}.` : "",
    published !== false ? "" : left ? "Not published yet." : "Not published yet: somebody changed other marks on this test after you opened this page. Look at them, then publish.",
  ].filter(Boolean).join(" ");
}
