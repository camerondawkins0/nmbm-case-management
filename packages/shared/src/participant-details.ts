import { z } from "zod";
import type { Permission } from "./permissions.js";

// NMBM work in Long Beach. "Today" for a date of service is the day it
// is there, not on the server, which runs on UTC: a note written at 6pm
// is still that day's.
export const ORG_TIME_ZONE = "America/Los_Angeles";

export function todayInOrg(now = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: ORG_TIME_ZONE }).format(now);
}

// A day plus or minus some days, as days: "2026-11-18" + 30. Done in UTC on
// purpose, where a day is always 24 hours. Local-time setDate() gave the same
// answer only while the server ran on UTC; in a zone with daylight saving it
// can land a day off across the change.
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Empty means "not given", so a cleared box clears the value.
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const text = (max: number) => z.preprocess(blankToNull, z.string().trim().max(max).nullish());

// Ten digits, however they were typed; a leading 1 is dropped.
const phone = z.preprocess(
  blankToNull,
  z
    .string()
    .transform((v) => v.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""))
    .refine((v) => /^\d{10}$/.test(v), { message: "A phone number has 10 digits, like (562) 555-0134" })
    .nullish(),
);

export function formatPhone(digits: string | null | undefined) {
  if (!digits) return "";
  return /^\d{10}$/.test(digits) ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : digits;
}

// The Medi-Cal Client Index Number: eight digits and a check letter.
export const MEDI_CAL_CIN_PATTERN = /^\d{8}[A-Z]$/;

export const participantDetailsSchema = z.object({
  phone,
  email: z.preprocess(blankToNull, z.string().trim().toLowerCase().email().max(200).nullish()),
  addressLine1: text(200),
  addressLine2: text(200),
  city: text(100),
  state: z.preprocess(
    blankToNull,
    z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{2}$/, "Use the two-letter state code, like CA")
      .nullish(),
  ),
  postalCode: z.preprocess(
    blankToNull,
    z
      .string()
      .trim()
      .regex(/^\d{5}(-\d{4})?$/, "A ZIP code is 5 digits, or 5 and 4 like 90802-1234")
      .nullish(),
  ),
  mediCalCin: z.preprocess(
    blankToNull,
    z
      .string()
      .transform((v) => v.replace(/\s/g, "").toUpperCase())
      .refine((v) => MEDI_CAL_CIN_PATTERN.test(v), { message: "A Medi-Cal CIN is 8 digits and a letter, like 91234567A" })
      .nullish(),
  ),
  // Each plan formats its own, so it's only trimmed.
  planMemberId: text(40),
  // Another agency's or funder's number for the same person. Their
  // format, so only trimmed; not unique, since two agencies can collide.
  externalId: text(100),
  // The plan's prior authorization number for the client's services
  // (migration 0036). The plan's format, so only trimmed. One per client,
  // as asked: Community Supports authorizations keep their own numbers.
  priorAuthorizationNumber: text(100),
  emergencyContactName: text(200),
  emergencyContactPhone: phone,
  emergencyContactRelationship: text(100),
  // Their doctor or clinic (migration 0054).
  primaryCareName: text(200),
  primaryCarePhone: phone,
});
export type ParticipantDetails = z.infer<typeof participantDetailsSchema>;
export const PARTICIPANT_DETAIL_FIELDS = Object.keys(participantDetailsSchema.shape) as (keyof ParticipantDetails)[];

// Changing them afterward: only what's sent changes.
export const participantDetailsUpdateSchema = participantDetailsSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });

// For the audit line and the screen: which fields changed, never the
// values, which are PHI.
export const PARTICIPANT_DETAIL_LABELS: Record<keyof ParticipantDetails, string> = {
  phone: "Phone",
  email: "Email",
  addressLine1: "Address",
  addressLine2: "Address line 2",
  city: "City",
  state: "State",
  postalCode: "ZIP code",
  mediCalCin: "Medi-Cal CIN",
  planMemberId: "Health plan member ID",
  externalId: "External ID",
  priorAuthorizationNumber: "Prior authorization number",
  emergencyContactName: "Emergency contact",
  emergencyContactPhone: "Emergency contact phone",
  emergencyContactRelationship: "Emergency contact relationship",
  primaryCareName: "Primary care provider",
  primaryCarePhone: "Primary care phone",
};

// Details only some people may see (Cameron, 2026-12-10): each needs its
// own permission on top of seeing the client. Without it the field is
// left out of everything the server sends (the record, lists, search,
// reports, downloads), it can't be searched by, and it can't be written,
// since a change you can't see is a change you can't check.
export const RESTRICTED_DETAIL_FIELDS = {
  externalId: "participants.external_id.view",
  priorAuthorizationNumber: "participants.prior_auth.view",
} as const satisfies Partial<Record<keyof ParticipantDetails, Permission>>;
export type RestrictedDetailField = keyof typeof RESTRICTED_DETAIL_FIELDS;

// The restricted fields this person can't see.
export function hiddenDetailFields(held: ReadonlySet<string> | readonly string[]): RestrictedDetailField[] {
  const has = (p: string) => (Array.isArray(held) ? held.includes(p) : (held as ReadonlySet<string>).has(p));
  return (Object.keys(RESTRICTED_DETAIL_FIELDS) as RestrictedDetailField[]).filter(
    (k) => !has(RESTRICTED_DETAIL_FIELDS[k]),
  );
}

// A copy without the fields named: gone, not blanked, so nobody reads
// "no External ID" where there is one they may not see.
export function withoutFields<T extends object>(row: T, hidden: readonly string[]): T {
  if (hidden.length === 0) return row;
  const copy = { ...row } as Record<string, unknown>;
  for (const k of hidden) delete copy[k];
  return copy as T;
}

// The client ID: NMBM-0001, NMBM-0002 and so on, assigned by the
// database when the record is made (migration 0035). Searching for one
// accepts it however it's likely to be typed: "NMBM-0012", "nmbm 12",
// "0012" or "12". The number it names, or null when the text isn't one.

export function clientNumberFromSearch(text: string): number | null {
  const m = text.trim().match(/^(?:nmbm[\s-]*)?0*(\d{1,15})$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
