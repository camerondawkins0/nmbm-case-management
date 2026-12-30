import { z } from "zod";
import { formatClockTime } from "./clinical-notes.js";
import { OUTREACH_METHODS, OUTREACH_METHOD_LABELS } from "./outreach.js";

/* ------------------------------------------------------------------ *
 * What a health plan's audit looks for on a record that the record had
 * no place for (migration 0054). Each is a fact somebody writes down
 * where they're already working: on the note, the care plan, the ECM
 * enrollment or the client's details. The compliance report reads them
 * (compliance-report.ts); nobody fills in the audit.
 * ------------------------------------------------------------------ */

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optionalText = (max: number) => z.preprocess(blankToNull, z.string().trim().max(max).nullish());
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

// --- How the plan sent a referral -------------------------------------------

export const PLAN_FEEDS = ["daily", "monthly"] as const;
export type PlanFeed = (typeof PLAN_FEEDS)[number];
export const PLAN_FEED_LABELS: Record<PlanFeed, string> = {
  daily: "Daily referral",
  monthly: "Monthly member list",
};

// --- ECM enrollment ----------------------------------------------------------

// The state's populations of focus for ECM (DHCS, ECM Policy Guide). In
// code, not a Settings list: they're the state's to change, not NMBM's.
export const ECM_POPULATIONS = [
  "homelessness",
  "avoidable_hospital",
  "mental_health_substance_use",
  "incarceration",
  "long_term_care_risk",
  "nursing_facility",
  "ccs",
  "child_welfare",
  "birth_equity",
] as const;
export type EcmPopulation = (typeof ECM_POPULATIONS)[number];
export const ECM_POPULATION_LABELS: Record<EcmPopulation, string> = {
  homelessness: "Experiencing homelessness",
  avoidable_hospital: "At risk for avoidable hospital or ED use",
  mental_health_substance_use: "Serious mental health or substance use needs",
  incarceration: "Transitioning from incarceration",
  long_term_care_risk: "At risk for long-term care institutionalization",
  nursing_facility: "Moving from a nursing facility to the community",
  ccs: "Children and youth in California Children's Services",
  child_welfare: "Children and youth in child welfare",
  birth_equity: "Birth equity (pregnant or postpartum)",
};

// --- What a care plan covers -------------------------------------------------

export const CARE_PLAN_AREAS = [
  "physical_health",
  "mental_health",
  "oral_health",
  "substance_use",
  "long_term_services",
  "palliative_care",
  "social_supports",
  "social_needs",
  "case_conferences",
] as const;
export type CarePlanArea = (typeof CARE_PLAN_AREAS)[number];

export const PRACTICAL_SUPPORTS = [
  "medication_review",
  "scheduling",
  "transportation",
  "accompaniment",
  "barriers",
] as const;
export type PracticalSupport = (typeof PRACTICAL_SUPPORTS)[number];

export type CoverageItem = CarePlanArea | PracticalSupport;
export const COVERAGE_ITEMS: readonly CoverageItem[] = [...CARE_PLAN_AREAS, ...PRACTICAL_SUPPORTS];
export const COVERAGE_LABELS: Record<CoverageItem, string> = {
  physical_health: "Physical health",
  mental_health: "Mental health",
  oral_health: "Oral health",
  substance_use: "Substance use",
  long_term_services: "Long-term services",
  palliative_care: "Palliative care",
  social_supports: "Social supports",
  social_needs: "Social needs",
  case_conferences: "Case conferences",
  medication_review: "Medication review",
  scheduling: "Scheduling appointments",
  transportation: "Transportation",
  accompaniment: "Going with them to appointments",
  barriers: "Help with other barriers",
};

// "yes" is in the plan, for an area, and offered, for a support. Left out,
// nobody has said.
export const COVERAGE_MARKS = ["yes", "not_needed"] as const;
export type CoverageMark = (typeof COVERAGE_MARKS)[number];
export type CarePlanCoverage = Partial<Record<CoverageItem, CoverageMark>>;

// Only what's sent changes; null takes a mark back off.
export const carePlanCoverageSchema = z
  .object(Object.fromEntries(COVERAGE_ITEMS.map((k) => [k, z.enum(COVERAGE_MARKS).nullable()])) as Record<CoverageItem, z.ZodNullable<z.ZodEnum<{ yes: "yes"; not_needed: "not_needed" }>>>)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });
export type CarePlanCoverageChange = z.infer<typeof carePlanCoverageSchema>;

// --- Who a care plan was shared with -----------------------------------------

export const CARE_PLAN_RECIPIENTS = ["health_plan", "primary_care", "care_team", "client_family", "other"] as const;
export type CarePlanRecipient = (typeof CARE_PLAN_RECIPIENTS)[number];
export const CARE_PLAN_RECIPIENT_LABELS: Record<CarePlanRecipient, string> = {
  health_plan: "Health plan",
  primary_care: "Primary care provider",
  care_team: "Care team",
  client_family: "Client or family",
  other: "Someone else",
};

export const carePlanShareSchema = z
  .object({
    sharedOn: z.string().date(),
    recipients: z
      .array(z.enum(CARE_PLAN_RECIPIENTS))
      .min(1, "Say who it was shared with")
      .refine((v) => new Set(v).size === v.length, "Tick each once"),
    detail: optionalText(500),
  })
  .refine((v) => !v.recipients.includes("other") || !!v.detail, { message: "Say who else it was shared with", path: ["detail"] });
export type CarePlanShareInput = z.infer<typeof carePlanShareSchema>;
export const carePlanShareVoidSchema = z.object({ reason: z.string().trim().min(1).max(500) });

export type CarePlanShare = {
  id: string;
  sharedOn: string;
  recipients: CarePlanRecipient[];
  detail: string | null;
  recordedByName: string;
  createdAt: string | Date;
  voidedAt: string | Date | null;
  voidReason: string | null;
};

// --- Support people ----------------------------------------------------------

export const supportPersonSchema = z.object({
  name: z.string().trim().min(1, "Enter their name").max(200),
  relationship: optionalText(100),
  phone: z.preprocess(
    blankToNull,
    z
      .string()
      .transform((v) => v.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""))
      .refine((v) => /^\d{10}$/.test(v), { message: "A phone number has 10 digits, like (562) 555-0134" })
      .nullish(),
  ),
  // The release that lets NMBM talk to them.
  consentId: z.preprocess(blankToNull, z.string().uuid().nullish()),
});
export type SupportPersonInput = z.infer<typeof supportPersonSchema>;
export const noSupportPeopleSchema = z.object({ none: z.boolean() });

export type SupportPerson = {
  id: string;
  name: string;
  relationship: string | null;
  phone: string | null;
  consentId: string | null;
  consentName: string | null;
  // Whether that form still stands today; null when none is named.
  releaseCurrent: boolean | null;
  recordedByName: string;
};
export type SupportPeople = { people: SupportPerson[]; noneRecordedAt: string | Date | null };

// --- What a contact was ------------------------------------------------------

export const CONTACT_ACTIVITIES = [
  "case_conference",
  "provider_contact",
  "health_coaching",
  "medication_review",
  "scheduling",
  "transportation",
  "accompaniment",
  "barriers",
] as const;
export type ContactActivity = (typeof CONTACT_ACTIVITIES)[number];
export const CONTACT_ACTIVITY_LABELS: Record<ContactActivity, string> = {
  case_conference: "Case conference",
  provider_contact: "Contact with their doctor or care team",
  health_coaching: "Health education or coaching",
  medication_review: "Medication review",
  scheduling: "Help scheduling an appointment",
  transportation: "Help with transportation",
  accompaniment: "Went with them to an appointment",
  barriers: "Help with another barrier",
};

export type NoteContactDetails = {
  // "14:30", where the contact was.
  time: string | null;
  method: (typeof OUTREACH_METHODS)[number] | null;
  activities: ContactActivity[];
  // Who was at a case conference, by name and part.
  attendees: string | null;
};

export const noteContactDetailsSchema = z
  .object({
    time: z.preprocess(blankToNull, z.string().regex(TIME_PATTERN, "Enter the time as hours and minutes").nullish()),
    method: z.preprocess(blankToNull, z.enum(OUTREACH_METHODS).nullish()),
    activities: z
      .array(z.enum(CONTACT_ACTIVITIES))
      .refine((v) => new Set(v).size === v.length, "Tick each once")
      .default([]),
    attendees: optionalText(1000),
  })
  .strict();
export type NoteContactDetailsInput = z.input<typeof noteContactDetailsSchema>;

/**
 * What has to be there for what was ticked, in words; empty when it all is.
 * A clinical note's own session times say when it was, so it isn't asked
 * for the time twice; housing work says how it was done in the same way.
 */
export function contactDetailsProblems(
  d: Pick<NoteContactDetails, "time" | "method" | "activities" | "attendees">,
  { reached, hasSessionTime = false, hasMethod = false }: { reached: boolean; hasSessionTime?: boolean; hasMethod?: boolean },
): string[] {
  const problems: string[] = [];
  if (!reached && d.activities.length > 0) problems.push("What a contact included is for one where you reached somebody");
  const timed = d.time !== null || hasSessionTime;
  if (d.activities.includes("case_conference")) {
    if (!d.attendees) problems.push("List who was at the case conference");
    if (!timed) problems.push("Add the time of the case conference");
  }
  if (d.activities.includes("health_coaching") && (!timed || !(d.method || hasMethod))) {
    problems.push("Add the time and method of the health education or coaching");
  }
  return problems;
}

/** As it's kept: null when nothing was said, and attendees only for a conference. */
export function normalContactDetails(input: NoteContactDetailsInput | null | undefined): NoteContactDetails | null {
  if (!input) return null;
  const d = noteContactDetailsSchema.parse(input);
  const activities = CONTACT_ACTIVITIES.filter((a) => d.activities.includes(a));
  const details: NoteContactDetails = {
    time: d.time ?? null,
    method: d.method ?? null,
    activities,
    attendees: activities.includes("case_conference") ? (d.attendees ?? null) : null,
  };
  return details.time || details.method || activities.length > 0 ? details : null;
}

/** "2:30 PM, by phone call": when and how, for a line under a note. */
export function contactWhenAndHow(d: NoteContactDetails | null | undefined): string {
  if (!d) return "";
  return [d.time && formatClockTime(d.time), d.method && OUTREACH_METHOD_LABELS[d.method].toLowerCase()].filter(Boolean).join(", ");
}
