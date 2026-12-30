import { z } from "zod";
import { moneySchema } from "./housing.js";
import { addDays } from "./participant-details.js";

// Appointments, transportation and financial assistance (asked for by
// NMBM's staff through the feedback page, December 2026): three logs on
// the client's record, each its own tab. They record what was arranged
// and what was given. None of them approves, pays or books anything.

export const APPOINTMENT_KINDS = [
  "medical",
  "dental",
  "behavioral_health",
  "housing",
  "benefits",
  "legal",
  "employment",
  "education",
  "id_documents",
  "other",
] as const;
export type AppointmentKind = (typeof APPOINTMENT_KINDS)[number];
export const APPOINTMENT_KIND_LABELS: Record<AppointmentKind, string> = {
  medical: "Medical",
  dental: "Dental",
  behavioral_health: "Mental health or substance use",
  housing: "Housing",
  benefits: "Benefits (Medi-Cal, CalFresh, SSI)",
  legal: "Court, probation or legal",
  employment: "Job or training",
  education: "School",
  id_documents: "DMV or ID documents",
  other: "Other",
};

export const APPOINTMENT_OUTCOMES = ["kept", "missed", "canceled"] as const;
export type AppointmentOutcome = (typeof APPOINTMENT_OUTCOMES)[number];
export const APPOINTMENT_OUTCOME_LABELS: Record<AppointmentOutcome, string> = {
  kept: "Kept",
  missed: "Missed",
  canceled: "Canceled",
};

export const RIDE_KINDS = ["shared_ride", "nmbm_vehicle", "medical_transport", "public_transit", "taxi", "other"] as const;
export type RideKind = (typeof RIDE_KINDS)[number];
export const RIDE_KIND_LABELS: Record<RideKind, string> = {
  shared_ride: "Shared ride (Uber, Lyft)",
  nmbm_vehicle: "NMBM vehicle",
  medical_transport: "Health plan transport",
  public_transit: "Bus or train",
  taxi: "Taxi",
  other: "Other",
};

export const RIDE_OUTCOMES = ["completed", "no_show", "canceled"] as const;
export type RideOutcome = (typeof RIDE_OUTCOMES)[number];
export const RIDE_OUTCOME_LABELS: Record<RideOutcome, string> = {
  completed: "Completed",
  no_show: "Client didn't show",
  canceled: "Canceled",
};

export const FINANCIAL_ASSISTANCE_KINDS = [
  "rent",
  "deposit",
  "utilities",
  "food",
  "clothing",
  "household",
  "transportation",
  "phone",
  "medical",
  "id_documents",
  "child_care",
  "other",
] as const;
export type FinancialAssistanceKind = (typeof FINANCIAL_ASSISTANCE_KINDS)[number];
export const FINANCIAL_ASSISTANCE_KIND_LABELS: Record<FinancialAssistanceKind, string> = {
  rent: "Rent",
  deposit: "Deposit or move-in costs",
  utilities: "Utilities",
  food: "Food or groceries",
  clothing: "Clothing",
  household: "Household or hygiene items",
  transportation: "Bus pass or gas",
  phone: "Phone",
  medical: "Medical costs",
  id_documents: "ID or document fees",
  child_care: "Child care",
  other: "Other",
};

export const PAYMENT_METHODS = ["check", "card", "cash", "gift_card", "bank_transfer", "voucher", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  check: "Check",
  card: "NMBM card",
  cash: "Cash",
  gift_card: "Gift card",
  bank_transfer: "Bank transfer",
  voucher: "Voucher",
  other: "Other",
};

// Where an appointment or a ride stands, derived from its day and what
// somebody recorded about it. "outcome_due" is one whose day has passed
// with nothing said: a stored "scheduled" would go on claiming it's still
// to come.
export type ArrangementState<O extends string> = O | "upcoming" | "today" | "outcome_due";
export function arrangementState<O extends string>(day: string, outcome: O | null, today: string): ArrangementState<O> {
  if (outcome) return outcome;
  return day > today ? "upcoming" : day === today ? "today" : "outcome_due";
}

// The days of upcoming appointments Today lists, counting today itself.
export const SCHEDULE_DAYS = 7;

// The same appointment or ride week after week, typed once. Each one is an
// entry of its own from then on, with its own outcome, and nothing ties
// them together: a clinic that moves one week moves only that one. So a
// long run is a lot to put right one at a time, which is why there's a
// most: three months of weeks, and repeated again when those are used up.
export const REPEAT_MOST = 12;
export const REPEAT_WEEKS = [1, 2] as const;
export const REPEAT_LABELS: Record<(typeof REPEAT_WEEKS)[number], string> = { 1: "Every week", 2: "Every 2 weeks" };
/** `times` counts the first one. */
export type Repeat = { everyWeeks: (typeof REPEAT_WEEKS)[number]; times: number };
export const repeatSchema = z.object({
  everyWeeks: z.union([z.literal(1), z.literal(2)]),
  times: z.number().int().min(2).max(REPEAT_MOST),
});

/** The days a repeat falls on, the first included. */
export function repeatDays(first: string, repeat: Repeat | null | undefined): string[] {
  if (!repeat) return [first];
  return Array.from({ length: repeat.times }, (_, i) => addDays(first, i * 7 * repeat.everyWeeks));
}

/** The next of a day's weeks still to come, with nothing down for it already. */
export function nextFreeWeek(day: string, taken: string[], today: string): string {
  let next = addDays(day, 7);
  while (next < today || taken.includes(next)) next = addDays(next, 7);
  return next;
}

type AppointmentLike = { kind: AppointmentKind; withWhom: string; startTime: string | null };
/**
 * Another week's turn of the same appointment: the same type with the same
 * people, on that day. The one at the same time, when there are two.
 */
export function sameAppointmentOn<T extends AppointmentLike & { appointmentDate: string; outcome: AppointmentOutcome | null; voidedAt: unknown }>(
  list: T[],
  like: AppointmentLike,
  day: string,
): T | null {
  const name = (s: string) => s.trim().toLowerCase();
  const found = list.filter(
    (a) => a.appointmentDate === day && !a.voidedAt && a.outcome !== "canceled" && a.kind === like.kind && name(a.withWhom) === name(like.withWhom),
  );
  return found.find((a) => a.startTime === like.startTime) ?? found[0] ?? null;
}

const date = z.string().date();
const clockTime = z.preprocess(
  (v) => (v === "" ? null : v),
  z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "A time of day, like 14:30")
    .nullish(),
);
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullish());
const optionalMoney = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), moneySchema.nullish());

const appointmentFields = z.object({
  kind: z.enum(APPOINTMENT_KINDS),
  appointmentDate: date,
  startTime: clockTime,
  withWhom: text(200),
  location: optionalText(300),
  note: optionalText(2000),
});
// Logged after the fact, the outcome comes with it: the first one's, when
// it repeats.
export const appointmentCreateSchema = appointmentFields.extend({
  outcome: z.enum(APPOINTMENT_OUTCOMES).nullish(),
  repeat: repeatSchema.nullish(),
});
export const appointmentUpdateSchema = appointmentFields.partial();
// Null takes back an outcome recorded by mistake.
export const appointmentOutcomeSchema = z.object({ outcome: z.enum(APPOINTMENT_OUTCOMES).nullable() });

const rideFields = z.object({
  kind: z.enum(RIDE_KINDS),
  rideDate: date,
  pickupTime: clockTime,
  fromAddress: text(300),
  toAddress: text(300),
  // There and back: one entry, one price for both ways.
  roundTrip: z.boolean(),
  price: optionalMoney,
  // Who drove, or the booking's confirmation number.
  driverOrConfirmation: optionalText(200),
  appointmentId: z.string().uuid().nullish(),
  note: optionalText(2000),
});
export const rideCreateSchema = rideFields.extend({ outcome: z.enum(RIDE_OUTCOMES).nullish(), repeat: repeatSchema.nullish() });
export const rideUpdateSchema = rideFields.partial();
// What it came to is known when it's over, so the price can be put right
// with the outcome. Left out, it stays as it was.
export const rideOutcomeSchema = z.object({ outcome: z.enum(RIDE_OUTCOMES).nullable(), price: optionalMoney });

const assistanceFields = z.object({
  kind: z.enum(FINANCIAL_ASSISTANCE_KINDS),
  givenDate: date,
  amount: moneySchema.refine((v) => Number(v) > 0, "More than zero"),
  paidTo: text(200),
  method: z.enum(PAYMENT_METHODS),
  reference: optionalText(100),
  fundingSource: optionalText(200),
  note: optionalText(2000),
  // A receipt already on the client's record.
  documentId: z.string().uuid().nullish(),
});
export const financialAssistanceCreateSchema = assistanceFields;
export const financialAssistanceUpdateSchema = assistanceFields.partial();
