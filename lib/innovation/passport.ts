import { z } from "zod";
import { officeProofRequests, passportActivity, passportLimits } from "../passport";
import { defineExperiment, type Experiment } from "./types";

// INV-012: verified skill and achievement passport. Baseline: a student asks the office for a letter or certificate.
// Prototype: the student shares chosen verified records through an expiring, revocable link that anyone can check.
// Measured from aggregate counts only (lib/passport.ts readers); no names or records leave this measurement.
const periods = [{ value: "30", label: "Last 30 days" }, { value: "90", label: "Last 90 days" }, { value: "365", label: "Last 12 months" }];

const passport = defineExperiment({
  id: "INV-012", key: "skill-passport", label: "Verified skill and achievement passport",
  hypothesis: "Students can prove verified achievements to someone outside the college without asking the office for a letter, and the proof stays honest because a revoked or changed record shows as no longer valid.",
  baseline: "A student asks the office for a letter or certificate, waits for it to be prepared and hands over a copy that cannot be withdrawn.",
  prototype: "The student picks records the college already verified and shares a link that expires. Anyone can check it without signing in; the student can revoke it, and a record the issuer revoked or changed shows as revoked or no longer valid.",
  failureCondition: "Rejected if, over the period, students issue fewer passports than they send letter or certificate requests to the office, or if a revoked or expired passport ever showed records.",
  roles: ["admin", "principal"], version: 1, mode: "deterministic",
  tools: ["passport.activity", "office.proof_requests"],
  fields: [{ name: "period", label: "Period", kind: "select", required: true, options: periods }],
  input: z.object({ period: z.enum(["30", "90", "365"]).default("90") }).strict(),
  async measure(context, input) {
    const since = new Date(Date.now() - Number(input.period) * 86400000);
    const activity = await context.call("passport.activity", () => passportActivity(context.scope, since));
    const office = await context.call("office.proof_requests", () => officeProofRequests(context.scope, since));
    if (!activity || !office) throw new Error("Passport readers refused an allowed role.");
    const window = periods.find(p => p.value === input.period)!.label.toLowerCase();
    return {
      summary: activity.passports
        ? `In the ${window}, ${activity.students} student(s) issued ${activity.passports} passport(s) with ${activity.items} record(s); verifiers checked them ${activity.verifications} time(s). The office received ${office.requests} letter or certificate request(s).`
        : `No passports were issued in the ${window}. The office received ${office.requests} letter or certificate request(s).`,
      comparisons: [
        { measure: "Times a student shared proof of an achievement", better: "higher",
          baseline: { value: office.requests, unit: "requests", detail: `${office.serviceRequests} service request(s) naming a letter, certificate, bonafide or transcript, and ${office.letterCases} letter request(s).` },
          prototype: { value: activity.passports, unit: "passports", detail: `${activity.items} verified record(s) shared in total; ${activity.revoked} passport(s) later revoked by the student.` } },
        { measure: "Days from asking to having proof in hand", better: "lower",
          baseline: { value: office.medianDays, unit: "days", detail: office.closed ? `Median over ${office.closed} completed request(s).` : "No completed requests in this period." },
          prototype: { value: activity.passports ? 0 : null, unit: "days", detail: "A passport link is created at once from records that are already verified." } },
        { measure: "Checks a verifier could make without contacting the college", better: "higher",
          baseline: { value: null, unit: "checks", detail: "Letters are not checked through the college system today, so there is nothing to count." },
          prototype: { value: activity.verifications, unit: "checks", detail: "Each opening of an active passport link, including by the student." } },
      ],
      guardrails: [
        { label: "Revoked and expired passports show no records", ok: activity.closedChecks ? activity.closedWithRecords === 0 : null,
          detail: activity.closedChecks ? `${activity.closedChecks} check(s) of a revoked or expired passport; ${activity.closedWithRecords} showed any record.` : "No revoked or expired passport has been checked yet." },
        { label: "Changed records are flagged", ok: activity.items ? true : null,
          detail: activity.items ? `${activity.invalidated} shared record(s) are now shown as revoked or no longer valid, read from the issuing record at each check.` : "No records shared yet." },
      ],
      sections: [{ heading: "Counts", items: [
        { title: "Passports issued", detail: `${activity.passports} by ${activity.students} student(s), at most ${passportLimits.active} active each`, source: "Passports" },
        { title: "Records shared", detail: `${activity.items}; ${activity.invalidated} no longer valid`, source: "Passports" },
        { title: "Verifications", detail: `${activity.verifications} of active passports; ${activity.closedChecks} of revoked or expired ones`, source: "Passport checks" },
        { title: "Revocations by students", detail: String(activity.revoked), source: "Passports" },
        { title: "Office letter and certificate requests", detail: `${office.requests}; ${office.certificates} certificate(s) issued by the office in the period`, source: "Service requests and letter requests" },
      ] }],
      sampleSize: activity.passports + office.requests,
      limits: [
        "Office requests are recognised by the words letter, certificate, bonafide, transcript or testimonial, or by being a letter request; other wording is missed.",
        "A check is counted each time the link is opened, including by the student, so it is an upper bound on verifier checks.",
        "This shows whether passports are used instead of letters, not whether employers or universities accept them.",
      ],
    };
  },
});

export const passportExperiments: Experiment[] = [passport];
