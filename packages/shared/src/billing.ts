import { z } from "zod";
import { PAYERS } from "./enums.js";
import { ECM_POPULATIONS } from "./care-record.js";

// Health plan billing: CalAIM Enhanced Care Management (ECM), brought
// over from the WSL system's ecm-billing module (Cameron, 2026-12-10).
// NMBM bill the health plan for ECM visits; the plan turns the invoice
// into encounters it reports to DHCS. Four parts:
//
// - a contract: a health plan NMBM bill under, and who the invoice goes
//   to (the plan itself, or an intermediary such as FCHN);
// - an enrollment: a client authorized for ECM under a contract, between
//   two dates;
// - an encounter: the billing detail of one contact note, from which the
//   server works out the DHCS code. Nobody types a code;
// - an invoice: a contract's approved, un-invoiced encounters for a
//   period, as a CSV in DHCS's invoice layout, then tracked with the plan.
//
// What's derived rather than stored (CLAUDE.md rule 9): an encounter's
// date, client and rendering staff member are its note's; whether it's
// covered, and by which contract, is worked out from the enrollments and
// that date; its staff type is the note's clinical-staff mark, fixed when
// the note was written.

export const ECM_STAFF_TYPES = ["clinical", "non_clinical"] as const;
export type EcmStaffType = (typeof ECM_STAFF_TYPES)[number];
export const ECM_STAFF_TYPE_LABELS: Record<EcmStaffType, string> = {
  clinical: "Clinical staff",
  non_clinical: "Non-clinical staff",
};

export const ECM_MODALITIES = ["in_person", "telehealth"] as const;
export type EcmModality = (typeof ECM_MODALITIES)[number];
export const ECM_MODALITY_LABELS: Record<EcmModality, string> = {
  in_person: "In person",
  telehealth: "Telehealth or phone",
};

export const ECM_EVENT_TYPES = ["core_service", "outreach", "team_conference"] as const;
export type EcmEventType = (typeof ECM_EVENT_TYPES)[number];
export const ECM_EVENT_TYPE_LABELS: Record<EcmEventType, string> = {
  core_service: "ECM core service",
  outreach: "Outreach",
  team_conference: "Team conference",
};

// DHCS's coding guidance covers ECM and each Community Support. ECM codes
// are worked out for a billed note; Community Supports codes are chosen
// for logged housing work and paid deposits (community-supports-billing.ts).
export const HCPCS_PROGRAMS = ["ecm", "community_supports"] as const;
export type HcpcsProgram = (typeof HCPCS_PROGRAMS)[number];
export const HCPCS_PROGRAM_LABELS: Record<HcpcsProgram, string> = {
  ecm: "Enhanced Care Management",
  community_supports: "Community Supports",
};

export const ECM_OUTREACH_OUTCOMES = ["successful", "unsuccessful"] as const;
export type EcmOutreachOutcome = (typeof ECM_OUTREACH_OUTCOMES)[number];
export const ECM_OUTREACH_OUTCOME_LABELS: Record<EcmOutreachOutcome, string> = {
  successful: "Reached them",
  unsuccessful: "Didn't reach them",
};

// No draft: an invoice is made by generating it, and generating it is
// sending it. Voiding releases its encounters to be invoiced again.
export const ECM_INVOICE_STATUSES = ["submitted", "paid", "rejected", "voided"] as const;
export type EcmInvoiceStatus = (typeof ECM_INVOICE_STATUSES)[number];
export const ECM_INVOICE_STATUS_LABELS: Record<EcmInvoiceStatus, string> = {
  submitted: "Submitted",
  paid: "Paid",
  rejected: "Rejected",
  voided: "Voided",
};

// Where an encounter stands, worked out each time it's read.
export const ENCOUNTER_STATES = [
  "voided",
  "invoiced",
  "not_covered",
  "awaiting_note_approval",
  "ready",
] as const;
export type EncounterState = (typeof ENCOUNTER_STATES)[number];
export const ENCOUNTER_STATE_LABELS: Record<EncounterState, string> = {
  voided: "Voided",
  invoiced: "Invoiced",
  not_covered: "No enrollment that day",
  awaiting_note_approval: "Waiting on note approval",
  ready: "Ready to invoice",
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-01-31");

// Money as a string, in dollars, all the way to the numeric column
// (CLAUDE.md rule 5): 450.10 must never become 450.09999999999997.
export const moneyString = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, "An amount in dollars, like 450 or 450.50");

const unitString = z
  .string()
  .trim()
  .regex(/^\d{1,6}(\.\d{1,2})?$/, "A unit count, like 1 or 1.5")
  .refine((v) => Number(v) > 0, "A billable encounter is at least one unit");

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optionalDay = z.preprocess(blankToNull, day.nullish());

// --- Contracts ------------------------------------------------------------

export const billingContractSchema = z.object({
  name: z.string().trim().min(1).max(120),
  // The health plan the members belong to.
  payer: z.enum(PAYERS),
  // Who the invoice is addressed to, as the invoice's Payer name and ID:
  // the plan, or the intermediary billing for it (FCHN). Not the same
  // thing as the plan, which is why there are two (docs/ARCHITECTURE.md).
  invoicePayerName: z.string().trim().min(1).max(200),
  invoicePayerId: z.preprocess(blankToNull, z.string().trim().max(40).nullish()),
  // The contract's rate for one unit, offered when an encounter is
  // recorded. Optional: some contracts pay by the month, not the visit.
  unitRate: z.preprocess(blankToNull, moneyString.nullish()),
});
export type BillingContractInput = z.infer<typeof billingContractSchema>;
export const billingContractUpdateSchema = billingContractSchema
  .partial()
  .extend({ active: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });

// --- NMBM as a billing entity -------------------------------------------

export const billingProfileSchema = z.object({
  legalName: z.string().trim().min(1).max(200),
  npi: z.string().trim().regex(/^\d{10}$/, "An NPI is ten digits"),
  tin: z.string().trim().regex(/^\d{2}-?\d{7}$/, "A TIN is nine digits, like 12-3456789"),
  phone: z.string().trim().min(1).max(40),
  address: z.string().trim().min(1).max(200),
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Use the two-letter state code, like CA"),
  zip: z.string().trim().regex(/^\d{5}(-\d{4})?$/, "A ZIP code is 5 digits, or 5 and 4"),
});
export type BillingProfileInput = z.infer<typeof billingProfileSchema>;

// A staff member's own NPI: the invoice's rendering provider.
export const staffNpiSchema = z.object({
  npi: z.preprocess(blankToNull, z.string().trim().regex(/^\d{10}$/, "An NPI is ten digits").nullish()),
});

// --- Enrollment -----------------------------------------------------------

// The plan decides who is eligible; this records it. Backdating is normal:
// the authorization arrives after the work.
export const ecmEnrollmentSchema = z.object({
  contractId: z.string().uuid(),
  // From the state's list (care-record.ts).
  population: z.preprocess(blankToNull, z.enum(ECM_POPULATIONS).nullish()),
  enrollmentDate: day,
  // The day the plan was told they enrolled, if it has been.
  planNotifiedOn: optionalDay,
});
export type EcmEnrollmentInput = z.infer<typeof ecmEnrollmentSchema>;

// Filled in or put right later: an enrollment recorded before there was a
// list to choose from, and a plan told afterwards. Only what's sent changes.
export const ecmEnrollmentUpdateSchema = z
  .object({
    population: z.preprocess(blankToNull, z.enum(ECM_POPULATIONS).nullable()),
    planNotifiedOn: z.preprocess(blankToNull, day.nullable()),
    endNotifiedOn: z.preprocess(blankToNull, day.nullable()),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });
export type EcmEnrollmentUpdate = z.infer<typeof ecmEnrollmentUpdateSchema>;

export const ecmDisenrollSchema = z.object({
  disenrollmentDate: day,
  disenrollmentReason: z.string().trim().min(1).max(500),
  endNotifiedOn: optionalDay,
});

// --- The encounter ---------------------------------------------------------

// An ICD-10-CM code: a letter, two characters, then up to four after the
// dot. The shape only: whether the code exists is the plan's to check.
export const ICD10_PATTERN = /^[A-Z][0-9][0-9A-Z](\.?[0-9A-Z]{1,4})?$/;
export const isIcd10 = (code: string) => ICD10_PATTERN.test(code.trim().toUpperCase());

// The social needs codes (ICD-10-CM Z59 and nearby, FY2026) offered on
// every note's billing beside NMBM's own list (Settings → Diagnosis codes).
// Housing and economic circumstances are most of what ECM bills under.
export const SDOH_DIAGNOSIS_CODES: readonly (readonly [code: string, name: string])[] = [
  ["Z59.00", "Homelessness, unspecified"],
  ["Z59.01", "Sheltered homelessness"],
  ["Z59.02", "Unsheltered homelessness"],
  ["Z59.10", "Inadequate housing, unspecified"],
  ["Z59.11", "Inadequate housing environmental temperature"],
  ["Z59.12", "Inadequate housing utilities"],
  ["Z59.19", "Other inadequate housing"],
  ["Z59.2", "Discord with neighbors, lodgers and landlord"],
  ["Z59.3", "Problems related to living in residential institution"],
  ["Z59.41", "Food insecurity"],
  ["Z59.48", "Other specified lack of adequate food"],
  ["Z59.5", "Extreme poverty"],
  ["Z59.6", "Low income"],
  ["Z59.71", "Insufficient health insurance coverage"],
  ["Z59.72", "Insufficient welfare support"],
  ["Z59.811", "Housing instability, housed, with risk of homelessness"],
  ["Z59.812", "Housing instability, housed, homelessness in past 12 months"],
  ["Z59.819", "Housing instability, housed, unspecified"],
  ["Z59.82", "Transportation insecurity"],
  ["Z59.861", "Financial insecurity, difficulty paying for utilities"],
  ["Z59.868", "Other specified financial insecurity"],
  ["Z59.869", "Financial insecurity, unspecified"],
  ["Z59.87", "Material hardship due to limited financial resources, not elsewhere classified"],
  ["Z59.89", "Other problems related to housing and economic circumstances"],
  ["Z59.9", "Problem related to housing and economic circumstances, unspecified"],
  ["Z60.2", "Problems related to living alone"],
  ["Z63.6", "Dependent relative needing care at home"],
  ["Z65.1", "Imprisonment and other incarceration"],
  ["Z65.2", "Problems related to release from prison"],
  ["Z65.3", "Problems related to other legal circumstances"],
];

const diagnosisCodes = z
  .array(z.string().trim().toUpperCase().regex(ICD10_PATTERN, "An ICD-10 code, like Z59.01"))
  .max(10, "Up to ten diagnosis codes")
  .refine((codes) => new Set(codes).size === codes.length, "Each diagnosis code once");

// What's filled in beside a note. The code is not here on purpose: the
// server works it out from these, the note's staff type and DHCS's table.
const encounterFields = {
  eventType: z.enum(ECM_EVENT_TYPES),
  modality: z.enum(ECM_MODALITIES),
  // CMS place of service: two digits (11 office, 12 home, 02 telehealth,
  // 04 homeless shelter, 99 other).
  placeOfService: z.string().trim().regex(/^\d{2}$/, "A place of service is two digits, like 11 or 12"),
  unitCount: unitString.default("1"),
  // Left out, it's the contract's rate.
  unitCost: moneyString.nullish(),
  homelessnessIndicator: z.boolean().default(false),
  diagnosisCodes: diagnosisCodes.default([]),
};

// Whether outreach reached them isn't asked: it's the note's contact
// result, which already says so.
export const ecmEncounterSchema = z.object(encounterFields);
export type EcmEncounterInput = z.infer<typeof ecmEncounterSchema>;

export const ecmEncounterUpdateSchema = z
  .object({
    eventType: encounterFields.eventType.optional(),
    modality: encounterFields.modality.optional(),
    placeOfService: encounterFields.placeOfService.optional(),
    unitCount: unitString.optional(),
    unitCost: moneyString.optional(),
    homelessnessIndicator: z.boolean().optional(),
    diagnosisCodes: diagnosisCodes.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });
export type EcmEncounterUpdate = z.infer<typeof ecmEncounterUpdateSchema>;

export const voidReasonSchema = z.object({ reason: z.string().trim().min(1).max(1000) });

// --- Invoices ----------------------------------------------------------------

export const ecmInvoiceSchema = z
  .object({
    // ECM encounters, or Community Supports work: one program an invoice.
    program: z.enum(HCPCS_PROGRAMS).default("ecm"),
    contractId: z.string().uuid(),
    periodStart: day,
    periodEnd: day,
    invoiceDate: day.optional(),
  })
  .refine((v) => v.periodEnd >= v.periodStart, { message: "The period can't end before it starts", path: ["periodEnd"] });
export type EcmInvoiceInput = z.infer<typeof ecmInvoiceSchema>;

export const ecmInvoiceStatusSchema = z.object({ status: z.enum(ECM_INVOICE_STATUSES) });

// Multiplying two strings of dollars and cents without a float: both are
// turned into whole hundredths first, so the answer is exact.
export function chargeFor(unitCount: string, unitCost: string): string {
  const hundredths = (v: string) => {
    const [whole, frac = ""] = v.trim().split(".");
    return BigInt(whole!) * 100n + BigInt((frac + "00").slice(0, 2));
  };
  const product = hundredths(unitCount) * hundredths(unitCost); // in ten-thousandths
  // Both have at most two places, so the product is exact; round half up to cents.
  const cents = (product + 50n) / 100n;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

// Adding up charges, the same way.
export function sumMoney(values: string[]): string {
  const cents = values.reduce((sum, v) => {
    const [whole, frac = ""] = v.split(".");
    return sum + BigInt(whole!) * 100n + BigInt((frac + "00").slice(0, 2));
  }, 0n);
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

export * from "./community-supports-billing.js";
