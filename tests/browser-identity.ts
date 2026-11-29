import { randomBytes } from "node:crypto";

/** One fictional address per browser journey keeps its login traffic outside other tests' rate-limit buckets. */
export function browserIdentity() {
  const [a,b,c]=randomBytes(3);
  return { "x-forwarded-for": `198.${18+a%2}.${b}.${c}` };
}
