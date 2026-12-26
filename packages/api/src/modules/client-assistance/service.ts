import type { Db } from "@nmbm/db";
import { appointments, documents, episodes, financialAssistance, housingDeposits, rides, users } from "@nmbm/db";
import { and, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  addDays,
  APPOINTMENT_KIND_LABELS,
  APPOINTMENT_OUTCOME_LABELS,
  arrangementState,
  FINANCIAL_ASSISTANCE_KIND_LABELS,
  RIDE_KIND_LABELS,
  RIDE_OUTCOME_LABELS,
  SCHEDULE_DAYS_AHEAD,
  todayInOrg,
  type appointmentCreateSchema,
  type appointmentOutcomeSchema,
  type appointmentUpdateSchema,
  type financialAssistanceCreateSchema,
  type financialAssistanceUpdateSchema,
  type rideCreateSchema,
  type rideOutcomeSchema,
  type rideUpdateSchema,
} from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { fromClinicalForm } from "../documents/service.js";

type In<T extends z.ZodTypeAny> = z.infer<T>;

/* ------------------------------------------------------------------ *
 * Finding things. Each "not found" is the words a route also uses when
 * the record is out of reach, so the two can't be told apart.
 * ------------------------------------------------------------------ */

export async function findAppointment(db: Db, id: string) {
  const [row] = await db.select().from(appointments).where(eq(appointments.id, id));
  if (!row) throw notFound("Appointment not found");
  return row;
}
export async function findRide(db: Db, id: string) {
  const [row] = await db.select().from(rides).where(eq(rides.id, id));
  if (!row) throw notFound("Ride not found");
  return row;
}
export async function findAssistance(db: Db, id: string) {
  const [row] = await db.select().from(financialAssistance).where(eq(financialAssistance.id, id));
  if (!row) throw notFound("Financial assistance not found");
  return row;
}

async function openEpisode(db: Db, participantId: string) {
  const [row] = await db
    .select({ id: episodes.id })
    .from(episodes)
    .where(and(eq(episodes.participantId, participantId), eq(episodes.status, "open")));
  if (!row) throw conflict("This client has no open stay — readmit them first");
  return row;
}

async function namesFor(db: Db, ids: (string | null)[]) {
  const wanted = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  if (wanted.length === 0) return new Map<string, string>();
  const rows = await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

const voidFields = (actorId: string, reason: string) => ({ voidedAt: new Date(), voidedById: actorId, voidReason: reason });
const outcomeFields = <O extends string>(outcome: O | null | undefined, actorId: string) =>
  outcome ? { outcome, outcomeById: actorId, outcomeAt: new Date() } : { outcome: null, outcomeById: null, outcomeAt: null };

// Something can be called off ahead of its day, but can't have happened,
// or been missed, before it.
function outcomeFits(outcome: string | null | undefined, day: string) {
  if (outcome && outcome !== "canceled" && day > todayInOrg()) {
    throw unprocessable("That day hasn't come yet. Record what happened once it has");
  }
}

// What an edit changed. Dates and money are written into the trail old and
// new, since the row keeps only the latest; anything typed (an address, a
// clinic, a note) is only named, because the audit log is read by people
// who may not see this client.
const TRAIL_VALUES = new Set(["appointmentDate", "rideDate", "price", "givenDate", "amount"]);
const FIELD_NAMES: Record<string, string> = {
  kind: "type",
  appointmentDate: "date",
  rideDate: "date",
  givenDate: "date",
  startTime: "time",
  pickupTime: "pickup time",
  withWhom: "who with",
  location: "where",
  fromAddress: "starting address",
  toAddress: "destination",
  roundTrip: "round trip",
  driverOrConfirmation: "driver or confirmation",
  appointmentId: "appointment",
  paidTo: "paid to",
  fundingSource: "funding source",
  documentId: "receipt",
};
function changesTo(row: Record<string, unknown>, input: Record<string, unknown>) {
  const same = (key: string, a: unknown, b: unknown) =>
    key === "price" || key === "amount"
      ? (a === null || b === null ? a === b : Number(a) === Number(b))
      : a === b;
  const changed = Object.entries(input).filter(([k, v]) => v !== undefined && !same(k, row[k], v));
  return {
    set: Object.fromEntries(changed),
    detail: changed
      .map(([k, v]) => {
        const name = FIELD_NAMES[k] ?? k;
        return TRAIL_VALUES.has(k) ? `${name} ${row[k] ?? "none"} to ${v ?? "none"}` : name;
      })
      .join(", "),
  };
}

/* ------------------------------------------------------------------ *
 * Appointments.
 * ------------------------------------------------------------------ */

export async function appointmentsFor(db: Db, participantId: string) {
  const rows = await db
    .select()
    .from(appointments)
    .where(eq(appointments.participantId, participantId))
    .orderBy(desc(appointments.appointmentDate), sql`${appointments.startTime} DESC NULLS LAST`, desc(appointments.createdAt));
  const names = await namesFor(db, rows.flatMap((r) => [r.recordedById, r.outcomeById]));
  const today = todayInOrg();
  return rows.map((r) => ({
    ...r,
    state: r.voidedAt ? ("void" as const) : arrangementState(r.appointmentDate, r.outcome, today),
    recordedByName: names.get(r.recordedById) ?? null,
    outcomeByName: r.outcomeById ? names.get(r.outcomeById) ?? null : null,
  }));
}

export async function addAppointment(db: Db, participantId: string, input: In<typeof appointmentCreateSchema>, actorId: string) {
  const episode = await openEpisode(db, participantId);
  const { outcome, ...fields } = input;
  outcomeFits(outcome, input.appointmentDate);
  const [row] = await db
    .insert(appointments)
    .values({ ...fields, ...outcomeFields(outcome, actorId), participantId, episodeId: episode.id, recordedById: actorId })
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "appointment.recorded",
    entityType: "participant",
    entityId: participantId,
    detail: `${APPOINTMENT_KIND_LABELS[input.kind]}, ${input.appointmentDate}${outcome ? `, ${APPOINTMENT_OUTCOME_LABELS[outcome].toLowerCase()}` : ""}`,
  });
  return row;
}

export async function updateAppointment(db: Db, id: string, input: In<typeof appointmentUpdateSchema>, actorId: string) {
  const row = await findAppointment(db, id);
  if (row.voidedAt) throw conflict("That appointment was voided");
  outcomeFits(row.outcome, input.appointmentDate ?? row.appointmentDate);
  const { set, detail } = changesTo(row, input);
  if (!detail) return row;
  const [updated] = await db.update(appointments).set(set).where(eq(appointments.id, id)).returning();
  await writeAudit(db, { actorUserId: actorId, action: "appointment.changed", entityType: "participant", entityId: row.participantId, detail });
  return updated;
}

export async function recordAppointmentOutcome(db: Db, id: string, input: In<typeof appointmentOutcomeSchema>, actorId: string) {
  const row = await findAppointment(db, id);
  if (row.voidedAt) throw conflict("That appointment was voided");
  outcomeFits(input.outcome, row.appointmentDate);
  const [updated] = await db.update(appointments).set(outcomeFields(input.outcome, actorId)).where(eq(appointments.id, id)).returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "appointment.outcome",
    entityType: "participant",
    entityId: row.participantId,
    detail: `${row.appointmentDate}: ${input.outcome ? APPOINTMENT_OUTCOME_LABELS[input.outcome].toLowerCase() : "outcome taken back"}`,
  });
  return updated;
}

export async function voidAppointment(db: Db, id: string, reason: string, actorId: string) {
  const row = await findAppointment(db, id);
  if (row.voidedAt) throw conflict("Already voided");
  const [updated] = await db.update(appointments).set(voidFields(actorId, reason)).where(eq(appointments.id, id)).returning();
  await writeAudit(db, { actorUserId: actorId, action: "appointment.voided", entityType: "participant", entityId: row.participantId, detail: reason });
  return updated;
}

/* ------------------------------------------------------------------ *
 * Transportation.
 * ------------------------------------------------------------------ */

export async function ridesFor(db: Db, participantId: string) {
  const [rows, [{ spent }]] = await Promise.all([
    db
      .select({
        ride: rides,
        appointmentKind: appointments.kind,
        appointmentWith: appointments.withWhom,
        appointmentVoidedAt: appointments.voidedAt,
      })
      .from(rides)
      .leftJoin(appointments, eq(appointments.id, rides.appointmentId))
      .where(eq(rides.participantId, participantId))
      .orderBy(desc(rides.rideDate), sql`${rides.pickupTime} DESC NULLS LAST`, desc(rides.createdAt)),
    // Added up in the database, as numerics (hard rule 5). Only rides that
    // are over: the price on one still to come is an estimate, and one
    // that was called off may never have been charged.
    db
      .select({ spent: sql<string>`coalesce(sum(${rides.price}), 0)::numeric(12,2)::text` })
      .from(rides)
      .where(and(eq(rides.participantId, participantId), isNull(rides.voidedAt), sql`${rides.outcome} IS NOT NULL`)),
  ]);
  const names = await namesFor(db, rows.flatMap(({ ride }) => [ride.recordedById, ride.outcomeById]));
  const today = todayInOrg();
  return {
    rides: rows.map(({ ride, appointmentKind, appointmentWith, appointmentVoidedAt }) => ({
      ...ride,
      state: ride.voidedAt ? ("void" as const) : arrangementState(ride.rideDate, ride.outcome, today),
      appointment: appointmentKind && appointmentWith && !appointmentVoidedAt ? { kind: appointmentKind, withWhom: appointmentWith } : null,
      recordedByName: names.get(ride.recordedById) ?? null,
      outcomeByName: ride.outcomeById ? names.get(ride.outcomeById) ?? null : null,
    })),
    spent,
  };
}

async function assertOwnAppointment(db: Db, participantId: string, appointmentId: string | null | undefined) {
  if (!appointmentId) return;
  const [row] = await db
    .select({ voidedAt: appointments.voidedAt })
    .from(appointments)
    .where(and(eq(appointments.id, appointmentId), eq(appointments.participantId, participantId)));
  // Said the same for another client's appointment as for none at all.
  if (!row || row.voidedAt) throw unprocessable("Choose one of this client's appointments");
}

export async function addRide(db: Db, participantId: string, input: In<typeof rideCreateSchema>, actorId: string) {
  const episode = await openEpisode(db, participantId);
  const { outcome, ...fields } = input;
  outcomeFits(outcome, input.rideDate);
  await assertOwnAppointment(db, participantId, input.appointmentId);
  const [row] = await db
    .insert(rides)
    .values({ ...fields, ...outcomeFields(outcome, actorId), participantId, episodeId: episode.id, recordedById: actorId })
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "ride.recorded",
    entityType: "participant",
    entityId: participantId,
    detail: `${RIDE_KIND_LABELS[input.kind]}, ${input.rideDate}${input.price ? `, $${input.price}` : ""}`,
  });
  return row;
}

export async function updateRide(db: Db, id: string, input: In<typeof rideUpdateSchema>, actorId: string) {
  const row = await findRide(db, id);
  if (row.voidedAt) throw conflict("That ride was voided");
  outcomeFits(row.outcome, input.rideDate ?? row.rideDate);
  if (input.appointmentId !== row.appointmentId) await assertOwnAppointment(db, row.participantId, input.appointmentId);
  const { set, detail } = changesTo(row, input);
  if (!detail) return row;
  const [updated] = await db.update(rides).set(set).where(eq(rides.id, id)).returning();
  await writeAudit(db, { actorUserId: actorId, action: "ride.changed", entityType: "participant", entityId: row.participantId, detail });
  return updated;
}

export async function recordRideOutcome(db: Db, id: string, input: In<typeof rideOutcomeSchema>, actorId: string) {
  const row = await findRide(db, id);
  if (row.voidedAt) throw conflict("That ride was voided");
  outcomeFits(input.outcome, row.rideDate);
  const price = changesTo(row, { price: input.price });
  const [updated] = await db
    .update(rides)
    .set({ ...outcomeFields(input.outcome, actorId), ...price.set })
    .where(eq(rides.id, id))
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "ride.outcome",
    entityType: "participant",
    entityId: row.participantId,
    detail: [`${row.rideDate}: ${input.outcome ? RIDE_OUTCOME_LABELS[input.outcome].toLowerCase() : "outcome taken back"}`, price.detail]
      .filter(Boolean)
      .join(", "),
  });
  return updated;
}

export async function voidRide(db: Db, id: string, reason: string, actorId: string) {
  const row = await findRide(db, id);
  if (row.voidedAt) throw conflict("Already voided");
  const [updated] = await db.update(rides).set(voidFields(actorId, reason)).where(eq(rides.id, id)).returning();
  await writeAudit(db, { actorUserId: actorId, action: "ride.voided", entityType: "participant", entityId: row.participantId, detail: reason });
  return updated;
}

/* ------------------------------------------------------------------ *
 * The same two logs across a caseload, for Today: what's coming, and
 * what has been and gone with nobody saying how it went.
 * ------------------------------------------------------------------ */

/** `participantIds` is the caller's to have narrowed to who they can see. */
export async function scheduleFor(db: Db, participantIds: string[], records: { appointments: boolean; rides: boolean }) {
  if (participantIds.length === 0) return { upcoming: [], outcomesDue: [] };
  const today = todayInOrg();
  const until = addDays(today, SCHEDULE_DAYS_AHEAD);
  const [appointmentRows, rideRows] = await Promise.all([
    db
      .select({
        id: appointments.id,
        participantId: appointments.participantId,
        day: appointments.appointmentDate,
        time: appointments.startTime,
        kind: appointments.kind,
        withWhom: appointments.withWhom,
        location: appointments.location,
      })
      .from(appointments)
      .where(
        and(
          inArray(appointments.participantId, participantIds),
          isNull(appointments.voidedAt),
          isNull(appointments.outcome),
          lte(appointments.appointmentDate, until),
        ),
      ),
    db
      .select({
        id: rides.id,
        participantId: rides.participantId,
        day: rides.rideDate,
        time: rides.pickupTime,
        kind: rides.kind,
        toAddress: rides.toAddress,
        appointmentId: rides.appointmentId,
      })
      .from(rides)
      .where(and(inArray(rides.participantId, participantIds), isNull(rides.voidedAt), isNull(rides.outcome), lte(rides.rideDate, until))),
  ]);

  const appointmentsAhead = new Map(appointmentRows.filter((a) => a.day >= today).map((a) => [a.id, a]));
  // The ride to an appointment is part of the same trip, so it's said on
  // the appointment's line. One whose appointment is off, or on another
  // day, stands alone: somebody still has to call it off or move it.
  const partOfTrip = (r: (typeof rideRows)[number]) =>
    r.appointmentId !== null && appointmentsAhead.get(r.appointmentId)?.day === r.day;
  const asAppointment = (a: (typeof appointmentRows)[number]) => ({
    ...a,
    entry: "appointment" as const,
    rides: rideRows.filter((r) => r.appointmentId === a.id && partOfTrip(r)).map((r) => ({ id: r.id, time: r.time, kind: r.kind })),
  });
  const asRide = ({ appointmentId: _, ...r }: (typeof rideRows)[number]) => ({ ...r, entry: "ride" as const });

  return {
    upcoming: [
      ...[...appointmentsAhead.values()].map(asAppointment),
      ...rideRows.filter((r) => r.day >= today && !partOfTrip(r)).map(asRide),
    ].sort(bySoonest),
    // Each kind only to somebody who can record its outcome.
    outcomesDue: [
      ...(records.appointments ? appointmentRows.filter((a) => a.day < today).map(asAppointment) : []),
      ...(records.rides ? rideRows.filter((r) => r.day < today).map(asRide) : []),
    ].sort(bySoonest),
  };
}

// One with no time comes first in its day, as it does on the record.
const bySoonest = (a: { day: string; time: string | null }, b: { day: string; time: string | null }) =>
  a.day.localeCompare(b.day) || (a.time ?? "").localeCompare(b.time ?? "");

/* ------------------------------------------------------------------ *
 * Financial assistance: a log of money already given, with its receipt.
 * ------------------------------------------------------------------ */

export async function assistanceFor(db: Db, participantId: string) {
  const total = (where = sql`true`) =>
    sql<string>`coalesce(sum(${financialAssistance.amount}) filter (where ${where}), 0)::numeric(12,2)::text`;
  const [rows, [totals], [deposits]] = await Promise.all([
    db
      .select({ entry: financialAssistance, documentDescription: documents.description, documentStatus: documents.status })
      .from(financialAssistance)
      .leftJoin(documents, eq(documents.id, financialAssistance.documentId))
      .where(eq(financialAssistance.participantId, participantId))
      .orderBy(desc(financialAssistance.givenDate), desc(financialAssistance.createdAt)),
    db
      .select({
        total: total(),
        thisStay: total(sql`${episodes.status} = 'open'`),
      })
      .from(financialAssistance)
      .innerJoin(episodes, eq(episodes.id, financialAssistance.episodeId))
      .where(and(eq(financialAssistance.participantId, participantId), isNull(financialAssistance.voidedAt))),
    // Community Supports deposits have their own approval and billing, on
    // the Housing tab. Their total is said here so nobody logs one twice.
    db
      .select({ paid: sql<string>`coalesce(sum(${housingDeposits.amount}), 0)::numeric(12,2)::text` })
      .from(housingDeposits)
      .where(and(eq(housingDeposits.participantId, participantId), eq(housingDeposits.status, "paid"), isNull(housingDeposits.voidedAt))),
  ]);
  const names = await namesFor(db, rows.map((r) => r.entry.recordedById));
  return {
    entries: rows.map(({ entry, documentDescription, documentStatus }) => ({
      ...entry,
      receipt: entry.documentId && documentDescription ? { id: entry.documentId, description: documentDescription, voided: documentStatus === "voided" } : null,
      recordedByName: names.get(entry.recordedById) ?? null,
    })),
    total: totals.total,
    totalThisStay: totals.thisStay,
    housingDepositsPaid: deposits.paid,
  };
}

function givenByNow(day: string | undefined) {
  if (day && day > todayInOrg()) throw unprocessable("The date can't be in the future. Log it once the money is given");
}

async function assertOwnReceipt(db: Db, participantId: string, documentId: string | null | undefined) {
  if (!documentId) return;
  const [doc] = await db
    .select({ status: documents.status, assessmentId: documents.assessmentId })
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.participantId, participantId)));
  // A receipt's description is shown to everyone who sees the entry, so a
  // file from a clinical form can't be one.
  if (!doc || doc.status !== "uploaded" || (doc.assessmentId && (await fromClinicalForm(db, doc.assessmentId)))) {
    throw unprocessable("Choose a receipt from this client's documents");
  }
}

export async function addAssistance(db: Db, participantId: string, input: In<typeof financialAssistanceCreateSchema>, actorId: string) {
  const episode = await openEpisode(db, participantId);
  givenByNow(input.givenDate);
  await assertOwnReceipt(db, participantId, input.documentId);
  const [row] = await db
    .insert(financialAssistance)
    .values({ ...input, participantId, episodeId: episode.id, recordedById: actorId })
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "financial_assistance.recorded",
    entityType: "participant",
    entityId: participantId,
    detail: `${FINANCIAL_ASSISTANCE_KIND_LABELS[input.kind]}, $${row.amount} on ${input.givenDate}`,
  });
  return row;
}

export async function updateAssistance(db: Db, id: string, input: In<typeof financialAssistanceUpdateSchema>, actorId: string) {
  const row = await findAssistance(db, id);
  if (row.voidedAt) throw conflict("That entry was voided");
  givenByNow(input.givenDate);
  if (input.documentId !== row.documentId) await assertOwnReceipt(db, row.participantId, input.documentId);
  const { set, detail } = changesTo(row, input);
  if (!detail) return row;
  const [updated] = await db.update(financialAssistance).set(set).where(eq(financialAssistance.id, id)).returning();
  await writeAudit(db, { actorUserId: actorId, action: "financial_assistance.changed", entityType: "participant", entityId: row.participantId, detail });
  return updated;
}

export async function voidAssistance(db: Db, id: string, reason: string, actorId: string) {
  const row = await findAssistance(db, id);
  if (row.voidedAt) throw conflict("Already voided");
  const [updated] = await db.update(financialAssistance).set(voidFields(actorId, reason)).where(eq(financialAssistance.id, id)).returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "financial_assistance.voided",
    entityType: "participant",
    entityId: row.participantId,
    detail: `$${row.amount} on ${row.givenDate}: ${reason}`,
  });
  return updated;
}
