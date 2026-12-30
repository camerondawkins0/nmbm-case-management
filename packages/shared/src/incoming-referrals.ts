import { z } from "zod";
import { PLAN_FEEDS } from "./care-record.js";
import { PAYERS } from "./enums.js";
import { participantDetailsSchema, todayInOrg } from "./participant-details.js";
import { receivedTimeField, REFERRAL_PRIORITIES } from "./outreach.js";

// People referred *to* NMBM. M17 only covered referrals going out; R5
// says substance-use referrals are expected soon and mental-health ones
// already arrive. Who sends them, and what each sender wants back, was
// never answered — so the sources below are broad, and the free-text
// name carries the specifics until NMBM give a partner list.
export const INCOMING_REFERRAL_SOURCES = [
  "health_plan",
  "hospital",
  "clinic",
  "court_probation",
  "community_org",
  "self",
  "other",
] as const;
export type IncomingReferralSource = (typeof INCOMING_REFERRAL_SOURCES)[number];

// new → contacting → admitted or closed. Nothing is deleted: a referral
// entered by mistake is closed as "entered in error", with who and why.
export const INCOMING_REFERRAL_STATUSES = ["new", "contacting", "admitted", "closed"] as const;
export type IncomingReferralStatus = (typeof INCOMING_REFERRAL_STATUSES)[number];

export const INCOMING_REFERRAL_CLOSE_REASONS = [
  "declined",
  "unable_to_reach",
  "not_eligible",
  "referred_elsewhere",
  "duplicate",
  "entered_in_error",
] as const;
export type IncomingReferralCloseReason = (typeof INCOMING_REFERRAL_CLOSE_REASONS)[number];

// The referrer isn't owed an outcome for these: there's nobody to tell
// about a self-referral, and "duplicate" or "entered in error" weren't
// referrals at all.
export const NO_OUTCOME_OWED_REASONS: ReadonlySet<IncomingReferralCloseReason> = new Set([
  "duplicate",
  "entered_in_error",
]);

export const incomingReferralCreateSchema = z.object({
  receivedDate: z.string().date(),
  sourceType: z.enum(INCOMING_REFERRAL_SOURCES),
  sourceName: z.string().trim().max(200).nullish(),
  sourceContact: z.string().trim().max(300).nullish(),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  dateOfBirth: z.string().date().nullish(),
  phone: z.string().trim().max(50).nullish(),
  payer: z.enum(PAYERS).nullish(),
  reason: z.string().trim().min(1).max(2000),
  // A health plan's referral starts a 72-hour clock (outreach.ts), so the
  // time it came in is asked for. Nobody else's does.
  receivedTime: receivedTimeField,
  priority: z.enum(REFERRAL_PRIORITIES).nullish(),
  planReferralDate: z.string().date().nullish(),
  planAssignedDate: z.string().date().nullish(),
  planFeed: z.enum(PLAN_FEEDS).nullish(),
}).refine((v) => v.sourceType !== "health_plan" || !!v.receivedTime, {
  message: "Enter the time the referral came in",
  path: ["receivedTime"],
}).refine((v) => !v.planReferralDate || !v.planAssignedDate || v.planAssignedDate >= v.planReferralDate, {
  message: "The plan can't have assigned them before it referred them",
  path: ["planAssignedDate"],
});
export type IncomingReferralCreate = z.infer<typeof incomingReferralCreateSchema>;

export const incomingReferralNoteSchema = z.object({ body: z.string().trim().min(1).max(2000) });

export const incomingReferralCloseSchema = z.object({
  reason: z.enum(INCOMING_REFERRAL_CLOSE_REASONS),
  note: z.string().trim().max(2000).nullish(),
});

export const incomingReferralLinkSchema = z.object({ participantId: z.string().uuid() });

/* ------------------------------------------------------------------ *
 * Partner links: a partner agency sends a referral in themselves,
 * without signing in, from a link NMBM gave them.
 * ------------------------------------------------------------------ */

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optionalText = (max: number, message: string) =>
  z.preprocess(blankToNull, z.string().trim().max(max, message).nullish());

export const partnerLinkCreateSchema = z.object({
  partnerName: z.string().trim().min(2, "Name the partner").max(200, "Keep the name under 200 characters"),
  // A partner is somebody else by definition, so not a self-referral.
  sourceType: z.enum(INCOMING_REFERRAL_SOURCES).refine((v) => v !== "self", {
    message: "A partner link can't be a self-referral",
  }),
  partnerContact: optionalText(300, "Keep the contact under 300 characters"),
  // The last day it works. Left out: until somebody revokes it.
  expiresOn: z.preprocess(blankToNull, z.string().date().nullish()),
});
export type PartnerLinkCreate = z.infer<typeof partnerLinkCreateSchema>;

// The address and phone are checked as intake checks them, so what a
// partner sends drops straight into the intake form when somebody is
// admitted from it.
const contactFields = participantDetailsSchema.pick({
  phone: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  postalCode: true,
}).shape;

export const partnerReferralSubmitSchema = z.object({
  firstName: z.string({ error: "Enter their first name" }).trim().min(1, "Enter their first name").max(100, "Keep it under 100 characters"),
  lastName: z.string({ error: "Enter their last name" }).trim().min(1, "Enter their last name").max(100, "Keep it under 100 characters"),
  dateOfBirth: z
    .string({ error: "Enter their date of birth" })
    .date("Enter their date of birth")
    .refine((v) => v >= "1900-01-01" && v <= todayInOrg(), { message: "Check the date of birth" }),
  ...contactFields,
  // Items from the partner_referral_needs list, checked against it when
  // the referral arrives. At least one of these or additionalNeeds.
  needIds: z.array(z.string().uuid("Choose from the list")).max(50).default([]),
  additionalNeeds: optionalText(2000, "Keep it under 2,000 characters"),
  // The partner confirms the person agreed to be referred and to these
  // details being shared with NMBM. Nothing is accepted without it.
  consent: z.literal(true, {
    error: "Confirm the person agreed to be referred",
  }),
  // One of the plans NMBM bill, or, if it's none of those, its name.
  insurancePlan: z.preprocess(blankToNull, z.enum(PAYERS).nullish()),
  insuranceOther: optionalText(120, "Keep it under 120 characters"),
  // Who filled it in, so NMBM can tell them what happened. Phone and
  // email are checked as a client's are, so a typo shows on the form
  // rather than when somebody tries to call back.
  referrerName: optionalText(150, "Keep it under 150 characters"),
  referrerPosition: optionalText(150, "Keep it under 150 characters"),
  referrerPhone: participantDetailsSchema.shape.phone,
  referrerEmail: z.preprocess(
    blankToNull,
    z.string().trim().toLowerCase().email("Check the email address").max(200, "Keep it under 200 characters").nullish(),
  ),
  // Left empty by people. A field no person sees, filled in by
  // something that fills in every field.
  website: z.string().max(500).optional(),
}).refine((v) => v.needIds.length > 0 || !!v.additionalNeeds, {
  message: "Tick at least one need, or describe what they need",
  path: ["needs"],
});
export type PartnerReferralSubmit = z.infer<typeof partnerReferralSubmitSchema>;
