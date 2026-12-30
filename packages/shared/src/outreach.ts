import { z } from "zod";
import { addDays, ORG_TIME_ZONE, todayInOrg } from "./participant-details.js";

// First outreach on a health plan's referral (NMBM, December 2026, from the
// plans' ECM audit): was the person reached out to within 72 hours of the
// referral? Cameron's reading, December 2026: the 72 hours run from the
// moment the referral came in, nights and weekends included, and any logged
// attempt answers it, whether or not the person was reached.
//
// Only the attempts and the times are stored. Whether outreach was on time
// is worked out here, each time it's asked, so correcting a time corrects
// the answer everywhere.

export const OUTREACH_HOURS = 72;
// A plan's urgent referral is also due by the end of the second business
// day after it came in (ILS's operations guide), so whichever of the two
// comes first. Holidays aren't modeled: NMBM haven't said which they
// observe, and treating one as a working day only makes the date stricter.
export const URGENT_BUSINESS_DAYS = 2;

export const REFERRAL_PRIORITIES = ["routine", "urgent"] as const;
export type ReferralPriority = (typeof REFERRAL_PRIORITIES)[number];
export const REFERRAL_PRIORITY_LABELS: Record<ReferralPriority, string> = { routine: "Routine", urgent: "Urgent" };

export const OUTREACH_METHODS = ["phone", "text", "email", "mail", "in_person"] as const;
export type OutreachMethod = (typeof OUTREACH_METHODS)[number];
export const OUTREACH_METHOD_LABELS: Record<OutreachMethod, string> = {
  phone: "Phone call",
  text: "Text message",
  email: "Email",
  mail: "Mail",
  in_person: "In person",
};

const wallClock = new Intl.DateTimeFormat("en-US", {
  timeZone: ORG_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

// How far Long Beach's clock is from UTC's at an instant, in milliseconds.
function offsetAt(at: number) {
  const p = Object.fromEntries(wallClock.formatToParts(at).map((x) => [x.type, Number(x.value)])) as Record<string, number>;
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(at / 1000) * 1000;
}

/** The instant Long Beach's clock read this day and time ("2027-01-04", "10:00"). */
export function orgInstant(day: string, time: string): Date {
  const asUtc = Date.parse(`${day}T${time}:00Z`);
  // Twice, because the first guess can sit on the other side of a change to
  // or from daylight saving.
  const guess = asUtc - offsetAt(asUtc);
  return new Date(asUtc - offsetAt(guess));
}

/** "14:30" as Long Beach's clock read at an instant, for a time field. */
export function orgTime(at: Date | string): string {
  const p = Object.fromEntries(wallClock.formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return `${p.hour}:${p.minute}`;
}

const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const isWeekend = (day: string) => weekday(day) === 0 || weekday(day) === 6;

export function addBusinessDays(day: string, n: number): string {
  let at = day;
  for (let left = n; left > 0; ) {
    at = addDays(at, 1);
    if (!isWeekend(at)) left -= 1;
  }
  return at;
}

/** Business days from one day to a later one: Friday to Monday is one. */
export function businessDaysBetween(from: string, to: string): number {
  let n = 0;
  for (let day = from; day < to; ) {
    day = addDays(day, 1);
    if (!isWeekend(day)) n += 1;
  }
  return n;
}

/** The last moment a first attempt is on time. */
export function outreachDueAt(receivedAt: Date | string, priority: ReferralPriority | null): Date {
  const received = new Date(receivedAt);
  const hours = received.getTime() + OUTREACH_HOURS * 3_600_000;
  if (priority !== "urgent") return new Date(hours);
  const lastDay = addBusinessDays(todayInOrg(received), URGENT_BUSINESS_DAYS);
  const endOfDay = orgInstant(addDays(lastDay, 1), "00:00").getTime() - 1;
  return new Date(Math.min(hours, endOfDay));
}

// on_time: the first attempt was made by the deadline. late: it was made
// after. missed: none yet and the deadline has gone. due: none yet, still
// time. ended_first: the referral was closed before the deadline with no
// attempt, so it was never owed one (a plan withdrew it, say).
export type OutreachState = "on_time" | "late" | "missed" | "due" | "ended_first";

export function outreachState(
  o: { dueAt: Date | string; firstAt: Date | string | null; closedAt?: Date | string | null },
  now = new Date(),
): OutreachState {
  const due = new Date(o.dueAt).getTime();
  if (o.firstAt) return new Date(o.firstAt).getTime() <= due ? "on_time" : "late";
  if (o.closedAt && new Date(o.closedAt).getTime() <= due) return "ended_first";
  return now.getTime() <= due ? "due" : "missed";
}

// A contact note counts too, so a case manager who has already written up
// the call isn't asked for it twice. A note has the day of the contact but
// not the time. Written the same day, the contact was before the note.
// Written up later, only the day is known, so it counts from the end of that
// day: on time only when the whole day was inside the deadline.
// A note that gives the time is taken at its word.
export function noteContactAt(serviceDate: string, writtenAt: Date | string, time: string | null = null): Date {
  if (time) return orgInstant(serviceDate, time);
  const written = new Date(writtenAt);
  if (todayInOrg(written) <= serviceDate) return written;
  return new Date(orgInstant(addDays(serviceDate, 1), "00:00").getTime() - 1);
}

/**
 * Whether today is the last working day before the deadline: a referral due
 * on Sunday is Friday's work, and on Saturday it's still the most urgent.
 */
export function outreachLastWorkingDay(dueAt: Date | string, now = new Date()): boolean {
  let day = todayInOrg(new Date(dueAt));
  while (isWeekend(day)) day = addDays(day, -1);
  return todayInOrg(now) >= day && now.getTime() <= new Date(dueAt).getTime();
}

/** "2 days 4 hours", "3 hours", "20 minutes": how long until or since. */
export function spanInWords(ms: number): string {
  const minutes = Math.floor(Math.abs(ms) / 60_000);
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (minutes < 60) return count(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return count(hours, "hour");
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? count(days, "day") : `${count(days, "day")} ${count(hours % 24, "hour")}`;
}

/* ------------------------------------------------------------------ *
 * What's sent
 * ------------------------------------------------------------------ */

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time of day, like 14:30");
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optionalText = (max: number) => z.preprocess(blankToNull, z.string().trim().max(max).nullish());

export const outreachCreateSchema = z.object({
  attemptedDate: z.string().date(),
  attemptedTime: clock,
  method: z.enum(OUTREACH_METHODS),
  reached: z.boolean(),
  note: optionalText(2000),
  // Asked for only when this is the first attempt and the deadline has gone.
  lateReason: optionalText(500),
});
export type OutreachCreate = z.infer<typeof outreachCreateSchema>;

export const referralTimingSchema = z
  .object({
    receivedDate: z.string().date(),
    receivedTime: clock,
    priority: z.enum(REFERRAL_PRIORITIES),
    planReferralDate: z.preprocess(blankToNull, z.string().date().nullable()),
    planAssignedDate: z.preprocess(blankToNull, z.string().date().nullable()),
    planFeed: z.preprocess(blankToNull, z.enum(["daily", "monthly"]).nullable()),
    lateReason: z.string().trim().min(1, "Say why").max(500),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" })
  .refine((v) => (v.receivedDate === undefined) === (v.receivedTime === undefined), {
    message: "Give both the date and the time it was received",
  });
export type ReferralTiming = z.infer<typeof referralTimingSchema>;

export const receivedTimeField = z.preprocess(blankToNull, clock.nullish());

export const lateReasonSchema = z.object({ lateReason: z.string().trim().min(1, "Say why").max(500) });

/* ------------------------------------------------------------------ *
 * What's answered
 * ------------------------------------------------------------------ */

export type OutreachAttempt = {
  id: string;
  attemptedAt: string;
  method: OutreachMethod;
  reached: boolean;
  note: string | null;
  recordedById: string;
  recordedByName: string;
  createdAt: string;
  voidedAt: string | null;
  voidReason: string | null;
};

/** The answer to "Was this client reached out to within 72 hours?" */
export type OutreachAnswer = {
  state: OutreachState;
  dueAt: string;
  // The first outreach that counts: an attempt (with its method), or a
  // contact note on the record (with the note).
  firstAt: string | null;
  firstByName: string | null;
  firstMethod: OutreachMethod | null;
  firstNoteId: string | null;
  // When the person was first actually spoken to, which is a separate
  // question: a voicemail stops the clock, and isn't a conversation.
  reachedAt: string | null;
  lateReason: string | null;
};

export type OutreachFields = { outreach: OutreachAnswer | null; attempts: OutreachAttempt[] };

export type FirstOutreachRow = {
  referralId: string;
  participantId: string | null;
  firstName: string;
  lastName: string;
  sourceName: string | null;
  priority: ReferralPriority | null;
  receivedAt: string;
  dueAt: string;
  state: "due" | "missed";
  workerId: string | null;
  workerName: string | null;
};

export type OutreachMonth = {
  // "2027-01": the month the referral came in.
  month: string;
  referrals: number;
  onTime: number;
  late: number;
  missed: number;
  due: number;
  endedFirst: number;
  // On time out of those with an answer. Null until one has.
  percentOnTime: number | null;
};

export type OutreachProblem = {
  referralId: string;
  participantId: string | null;
  // Null when the person isn't a client yet and the reader doesn't work
  // referrals: they're counted, not named.
  firstName: string | null;
  lastName: string | null;
  clientId: string | null;
  workerName: string | null;
  priority: ReferralPriority | null;
  receivedAt: string;
  dueAt: string;
  state: "late" | "missed";
  firstAt: string | null;
  lateReason: string | null;
};

export type OutreachCompliance = { months: OutreachMonth[]; problems: OutreachProblem[] };
