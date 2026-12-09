// A student's USN exactly as the university issued it. Phone keyboards add spaces (often a trailing one after
// autocomplete) and invisible joiners, which the browser's own format check then rejected; we drop only those and
// uppercase, and never change a letter or digit.
import { z } from "zod";

export const normalizeUsn = (raw: string) => raw.replace(/[\s\u200B-\u200D\u2060\uFEFF]+/g, "").toUpperCase();
export const usnShape = /^[A-Z0-9]{6,16}$/;
export const usnMessage = "Enter your USN as it is on your college ID card, letters and numbers only (like 4PQ24EE003).";
export const usnField = z.string().transform(normalizeUsn).pipe(z.string().regex(usnShape, usnMessage));
