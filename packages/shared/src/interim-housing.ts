import { z } from "zod";
import { moneySchema } from "./housing.js";
import { addDays } from "./participant-details.js";

// Interim housing: a house of rooms and beds, and who is living in which
// bed. Ported from the WSL system's Dante's Place board, where it
// replaced a bed-utilization spreadsheet whose stored occupancy had
// drifted from its own dates. Separate from Community Supports (housing.ts),
// which is the plan's authorization and the work logged against it; a
// client can be in one, the other, or both.

// A stay is active, held (the bed kept for somebody away for a while,
// in hospital say), or terminated (the agreement ended, not just a move
// out). Terminated always has an exit date.
export const HOUSING_STAY_STATES = ["active", "on_hold", "terminated"] as const;
export type HousingStayState = (typeof HOUSING_STAY_STATES)[number];

// What kind of bed it is, which is what a funder counts placements by: an
// emergency bed for a night or a few weeks, a transitional one for a stay
// with a plan, an interim one while somebody waits for a home. Set per bed,
// since one room can hold more than one kind; a room sets all its beds at
// once. Fixed here because Cameron named the three for NMBM.
export const HOUSING_BED_TYPES = ["emergency", "transitional", "interim"] as const;
export type HousingBedType = (typeof HOUSING_BED_TYPES)[number];
export const HOUSING_BED_TYPE_LABELS: Record<HousingBedType, string> = {
  emergency: "Emergency",
  transitional: "Transitional",
  interim: "Interim",
};
const bedType = z.enum(HOUSING_BED_TYPES);

// The reviews of a stay, counted from the day they moved in, and the
// calls after they leave, counted from the day they left. The schedule is
// derived, never stored (hard rule 9): only a review or call somebody
// actually made is a row, so correcting an entry date moves every due date
// with it and nothing has to be kept in step.
export const HOUSING_REVIEW_OFFSETS = [90, 180] as const;
export const HOUSING_FOLLOW_UP_OFFSETS = [30, 60, 90] as const;
export const reviewName = (offset: number) => (offset === 180 ? "6-month review" : `${offset}-day review`);

export function reviewSchedule(entryDate: string) {
  return HOUSING_REVIEW_OFFSETS.map((dayOffset) => ({ dayOffset, dueOn: addDays(entryDate, dayOffset) }));
}
export function followUpScheduleAfterExit(exitDate: string) {
  return HOUSING_FOLLOW_UP_OFFSETS.map((dayOffset) => ({ dayOffset, dueOn: addDays(exitDate, dayOffset) }));
}

// What an exit outcome counts as in the quarterly figures. Carried as
// flags on the outcome, which NMBM keep in Settings, so the figures never
// match on an outcome's name: the spreadsheet the WSL board replaced
// compared against the words "Permanent Housing", and renaming the option
// silently zeroed the outcome it was renamed from.
export const EXIT_OUTCOME_COUNTS = ["positive_housing", "employment", "institution", "family_reunification"] as const;
export type ExitOutcomeCount = (typeof EXIT_OUTCOME_COUNTS)[number];
export const EXIT_OUTCOME_COUNT_LABELS: Record<ExitOutcomeCount, string> = {
  positive_housing: "Positive housing",
  employment: "Employment",
  institution: "Institution",
  family_reunification: "Family reunification",
};

const day = z.string().date();
const optionalText = (max: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.string().trim().max(max).nullish());
// Rent: dollars and cents as a string (hard rule 5). Null is "no amount
// recorded", which is a different answer from a typed 0.
const rent = moneySchema.nullish();

export const housingSiteSchema = z.object({ name: z.string().trim().min(1, "Give the house a name").max(80) });
export const housingSiteUpdateSchema = z
  .object({ name: z.string().trim().min(1).max(80).optional(), active: z.boolean().optional() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");

export const housingRoomCreateSchema = z.object({
  siteId: z.string().uuid(),
  // A label, not a number: houses skip 10, and rooms get names.
  name: z.string().trim().min(1, "Give the room a name").max(40),
  // The room's standard rate. It fills in a new placement and nothing
  // else: changing it never reaches somebody already living there.
  monthlyRent: rent,
  // Made with its beds, because a room with no beds holds nobody and is
  // the commonest way to end up with a board that looks broken.
  bedLabels: z.array(z.string().trim().min(1).max(10)).min(1, "A room needs at least one bed").max(20),
  // The screen always asks. Interim when a request doesn't say, so a page
  // still open from before types existed keeps working through a deploy.
  bedType: bedType.default("interim"),
});
export const housingRoomUpdateSchema = z
  // bedType sets every bed in the room that's in use.
  .object({ name: z.string().trim().min(1).max(40).optional(), monthlyRent: rent, active: z.boolean().optional(), bedType: bedType.optional() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");

export const housingBedCreateSchema = z.object({ label: z.string().trim().min(1).max(10), bedType: bedType.default("interim") });
export const housingBedUpdateSchema = z
  .object({ label: z.string().trim().min(1).max(10).optional(), active: z.boolean().optional(), bedType: bedType.optional() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");

// A bed out of service for a while. A bed gone for good is retired instead.
export const housingOutageCreateSchema = z
  .object({ startsOn: day, endsOn: day.nullish(), reason: optionalText(300) })
  .refine((v) => !v.endsOn || v.endsOn >= v.startsOn, { message: "An outage can't end before it starts", path: ["endsOn"] });
export const housingOutageEndSchema = z.object({ endsOn: day });
// The Utilization tab, for one kind of bed or the whole house.
export const housingUtilizationQuerySchema = z.object({ type: bedType.optional() });

const placementFields = {
  agreementId: z.string().uuid().nullish(),
  referralSourceId: z.string().uuid().nullish(),
  targetPopulationId: z.string().uuid().nullish(),
  // Three answers, not two: not asked is not no, and the quarterly figure
  // would otherwise count an unasked resident as a negative answer.
  enrolledInEducation: z.boolean().nullish(),
  servicePlanCompleted: z.boolean().nullish(),
  notes: optionalText(4000),
};

// Placing somebody. The entry date can be backdated: stays get written up
// after the fact, and the ones already on paper have to be enterable.
export const housingStayAdmitSchema = z.object({
  bedId: z.string().uuid(),
  participantId: z.string().uuid(),
  entryDate: day,
  // Left out, the room's standard rate is used. Sent, even as null, it's
  // used as sent: "this one pays nothing" is an answer, not a gap.
  monthlyRent: rent,
  ...placementFields,
});

// Correcting or changing a stay. The rent is the one field that changes
// rather than gets corrected (a sliding scale is reassessed when income
// changes); the audit line keeps what it was.
export const housingStayUpdateSchema = z
  .object({
    entryDate: day.optional(),
    monthlyRent: rent,
    // Hold the bed for somebody away for a while, or back in residence.
    // Terminating is an exit, not an edit.
    state: z.enum(["active", "on_hold"]).optional(),
    ...placementFields,
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");

// Recording the exit. The outcome is required: every quarterly rate is
// counted from it, and an exit with none quietly shrinks the figure that
// matters most to a funder.
export const housingStayExitSchema = z.object({
  exitDate: day,
  exitOutcomeId: z.string().uuid(),
  terminated: z.boolean().optional(),
  vacancyReason: optionalText(500),
});

export const housingStayMoveSchema = z.object({ bedId: z.string().uuid() });

// A review with a tick and no words isn't a review anybody can read later.
export const housingReviewSchema = z.object({
  dayOffset: z.union(HOUSING_REVIEW_OFFSETS.map((n) => z.literal(n)) as [z.ZodLiteral<90>, z.ZodLiteral<180>]),
  completedOn: day,
  note: z.string().trim().min(1, "Say what came out of the review").max(8000),
});

// A follow-up after they left is two facts: did you reach them, and are
// they still housed.
export const housingFollowUpSchema = z.object({
  dayOffset: z.union(
    HOUSING_FOLLOW_UP_OFFSETS.map((n) => z.literal(n)) as [z.ZodLiteral<30>, z.ZodLiteral<60>, z.ZodLiteral<90>],
  ),
  completedOn: day,
  stillHoused: z.boolean(),
  note: optionalText(2000),
});

// The month's narrative, and an escape hatch for its bed count: a month
// whose beds can't be reconstructed from outages can still be reported
// exactly as it was.
export const housingMonthNoteSchema = z.object({
  siteId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-\d{2}-01$/, "The first of a month"),
  narrative: optionalText(8000),
  totalBedsOverride: z.number().int().min(0).max(1000).nullish(),
});

export const housingStaysExportSchema = z
  .object({ siteId: z.string().uuid(), from: day, to: day })
  .refine((v) => v.from <= v.to, { message: "The start comes before the end" });

/* ------------------------------------------------------------------ *
 * The figures. Pure, so the arithmetic can be checked without a
 * database, and run over a few hundred rows at most — one house.
 * ------------------------------------------------------------------ */

// Days from a to b. Both are calendar days, so no time zone enters.
export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
const firstOfMonth = (d: string) => `${d.slice(0, 7)}-01`;
function nextMonth(first: string) {
  const d = new Date(`${first}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}
const minDay = (a: string, b: string) => (a < b ? a : b);
const maxDay = (a: string, b: string) => (a > b ? a : b);

// The nights a span covers inside [from, to): the entry day is a night
// and the exit day isn't, so the 9th of one month to the 9th of the next
// is 31 nights in a 31-day month, not 32. A stay still running counts
// through today. Taken from the tracker the WSL board replaced, so the
// numbers reconcile with what was reported before — changing it would
// restate every month already sent to a funder.
export function nightsWithin(entry: string, exit: string | null, from: string, to: string, today: string) {
  const end = minDay(exit ?? today, to);
  const start = maxDay(entry, from);
  return Math.max(0, daysBetween(start, end));
}

export type UtilizationBed = { id: string; active: boolean };
export type UtilizationOutage = { bedId: string; startsOn: string; endsOn: string | null };
export type UtilizationStay = {
  entryDate: string;
  exitDate: string | null;
  enrolledInEducation: boolean | null;
  counts: ExitOutcomeCount[];
  followUps: { dayOffset: number; stillHoused: boolean }[];
};
export type UtilizationMonthNote = { month: string; narrative: string | null; totalBedsOverride: number | null };

export type UtilizationMonth = {
  month: string;
  bedsInService: number;
  occupancyRate: number | null;
  admissions: number;
  exits: number;
  averageStayDays: number | null;
  exitsPositiveHousing: number;
  exitsEmployment: number;
  exitsInstitution: number;
  exitsFamilyReunification: number;
  totalBedsOverride: number | null;
  narrative: string | null;
  availableNights: number;
  utilizedNights: number;
};

export type UtilizationQuarter = {
  quarter: string;
  start: string;
  end: string;
  residentsServed: number;
  exits: number;
  positiveHousingRate: number | null;
  employmentRate: number | null;
  educationRate: number | null;
  housedAt90Rate: number | null;
  occupancyRate: number | null;
};

// Month by month, from the first stay to this month. Beds available are
// every active bed for every night, less the nights a bed was out of
// service, unless the month's count was set by hand. As in the WSL
// board, a retired bed leaves every month's count, past ones included;
// a bed that's down for a while is an outage, and keeps the history right.
export function monthlyUtilization(input: {
  beds: UtilizationBed[];
  outages: UtilizationOutage[];
  stays: UtilizationStay[];
  notes: UtilizationMonthNote[];
  today: string;
}): UtilizationMonth[] {
  const { beds, outages, stays, notes, today } = input;
  if (stays.length === 0) return [];
  const active = new Set(beds.filter((b) => b.active).map((b) => b.id));
  const first = firstOfMonth(stays.reduce((m, s) => minDay(m, s.entryDate), today));
  const last = firstOfMonth(today);
  const byMonth = new Map(notes.map((n) => [n.month, n]));
  const months: UtilizationMonth[] = [];
  for (let m = first; m <= last; m = nextMonth(m)) {
    const next = nextMonth(m);
    const days = daysBetween(m, next);
    const lost = outages
      .filter((o) => active.has(o.bedId))
      // An outage's end day is the day it's back, so it's counted like an exit.
      .reduce((n, o) => n + nightsWithin(o.startsOn, o.endsOn, m, next, next), 0);
    const note = byMonth.get(m);
    const override = note?.totalBedsOverride ?? null;
    const available = override !== null ? override * days : active.size * days - lost;
    const utilized = stays.reduce((n, s) => n + nightsWithin(s.entryDate, s.exitDate, m, next, today), 0);
    const exited = stays.filter((s) => s.exitDate && s.exitDate >= m && s.exitDate < next);
    const counting = (c: ExitOutcomeCount) => exited.filter((s) => s.counts.includes(c)).length;
    months.push({
      month: m,
      bedsInService: Math.round(available / days),
      occupancyRate: available > 0 ? utilized / available : null,
      admissions: stays.filter((s) => s.entryDate >= m && s.entryDate < next).length,
      exits: exited.length,
      averageStayDays:
        exited.length > 0
          ? Math.round((exited.reduce((n, s) => n + daysBetween(s.entryDate, s.exitDate!), 0) / exited.length) * 100) / 100
          : null,
      exitsPositiveHousing: counting("positive_housing"),
      exitsEmployment: counting("employment"),
      exitsInstitution: counting("institution"),
      exitsFamilyReunification: counting("family_reunification"),
      totalBedsOverride: override,
      narrative: note?.narrative ?? null,
      availableNights: available,
      utilizedNights: utilized,
    });
  }
  return months;
}

// The quarterly roll-up. Two of these had no source in the tracker and
// were typed in by hand each quarter; here education comes from the
// question on each stay and the 90-day figure from the calls actually
// made. Both are null rather than zero when nothing's been recorded: an
// unanswered question is not a negative answer.
export function quarterlyUtilization(months: UtilizationMonth[], stays: UtilizationStay[], today: string): UtilizationQuarter[] {
  if (months.length === 0) return [];
  const quarters = new Map<string, UtilizationMonth[]>();
  for (const m of months) {
    const month = Number(m.month.slice(5, 7));
    const start = `${m.month.slice(0, 4)}-${String(month - ((month - 1) % 3)).padStart(2, "0")}-01`;
    quarters.set(start, [...(quarters.get(start) ?? []), m]);
  }
  return [...quarters.entries()].map(([start, ms]) => {
    const end = addDays(nextMonth(nextMonth(nextMonth(start))), -1);
    const served = stays.filter((s) => s.entryDate <= end && (s.exitDate ?? today) >= start);
    const exited = stays.filter((s) => s.exitDate && s.exitDate >= start && s.exitDate <= end);
    const asked = served.filter((s) => s.enrolledInEducation !== null);
    const called = exited.flatMap((s) => s.followUps.filter((f) => f.dayOffset === 90));
    const available = ms.reduce((n, m) => n + m.availableNights, 0);
    const utilized = ms.reduce((n, m) => n + m.utilizedNights, 0);
    const rate = (n: number, of: number) => (of > 0 ? n / of : null);
    return {
      quarter: `Q${Math.floor((Number(start.slice(5, 7)) - 1) / 3) + 1} ${start.slice(0, 4)}`,
      start,
      end,
      residentsServed: served.length,
      exits: exited.length,
      positiveHousingRate: rate(exited.filter((s) => s.counts.includes("positive_housing")).length, exited.length),
      employmentRate: rate(exited.filter((s) => s.counts.includes("employment")).length, exited.length),
      educationRate: rate(asked.filter((s) => s.enrolledInEducation).length, asked.length),
      housedAt90Rate: rate(called.filter((f) => f.stillHoused).length, called.length),
      occupancyRate: rate(utilized, available),
    };
  });
}
