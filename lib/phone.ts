// A phone number as people type it on a phone: "+91 98450-12345", "(0821) 241 1234", "98450.12345". The browser's own
// format check refused dashes and brackets. We keep the number as typed, turn separators into single spaces, and never
// change a digit; only when that would be too long to store are the spaces dropped.
import { z } from "zod";

const invisible = /[\u200B-\u200D\u2060\uFEFF]/g;

export const normalizePhone = (raw: string) => {
  const spaced = raw.replace(invisible, "").replace(/[\s\-.()/]+/g, " ").trim().replace(/^\+ /, "+");
  return spaced.length > 16 ? spaced.replace(/ /g, "") : spaced;
};
/** What is stored: an optional +, then digits and single spaces, 7 to 16 characters, at least 7 digits. */
export const phoneShape = /^(?=(?:\D*\d){7,15}\D*$)\+?[0-9 ]{7,16}$/;
export const phoneMessage = "Enter a phone number of 7 to 15 digits, like 98450 12345 or +91 98450 12345.";
export const phoneField = z.string().transform(normalizePhone).pipe(z.string().regex(phoneShape, phoneMessage));
/** Optional phone: empty means none. */
export const optionalPhone = z.preprocess(v => typeof v === "string" && normalizePhone(v) === "" ? undefined : v, phoneField.optional());
