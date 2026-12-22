import { boolean, date, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { participants } from "./participants.js";
import { episodes } from "./episodes.js";
import { users } from "./users.js";
import { documents } from "./documents.js";
import {
  appointmentKindEnum,
  appointmentOutcomeEnum,
  financialAssistanceKindEnum,
  paymentMethodEnum,
  rideKindEnum,
  rideOutcomeEnum,
} from "./enums.js";

// The record's Appointments, Transportation and Financial assistance tabs.
// Migration 0047 holds the checks. Voided, never deleted.
const voided = {
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidedById: uuid("voided_by_id").references(() => users.id),
  voidReason: text("void_reason"),
};
const recorded = {
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
};
// Said by a person, with who and when. Null while nobody has: whether that
// means "still to come" or "somebody owes an answer" is derived from the day.
const outcomeSaid = {
  outcomeById: uuid("outcome_by_id").references(() => users.id),
  outcomeAt: timestamp("outcome_at", { withTimezone: true }),
};

export const appointments = pgTable("appointments", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  episodeId: uuid("episode_id").notNull().references(() => episodes.id),
  kind: appointmentKindEnum("kind").notNull(),
  appointmentDate: date("appointment_date").notNull(),
  // "14:30", the wall clock where the appointment is. Not an instant.
  startTime: text("start_time"),
  withWhom: text("with_whom").notNull(),
  location: text("location"),
  note: text("note"),
  outcome: appointmentOutcomeEnum("outcome"),
  ...outcomeSaid,
  ...recorded,
  ...voided,
});

export const rides = pgTable("rides", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  episodeId: uuid("episode_id").notNull().references(() => episodes.id),
  appointmentId: uuid("appointment_id").references(() => appointments.id),
  kind: rideKindEnum("kind").notNull(),
  rideDate: date("ride_date").notNull(),
  pickupTime: text("pickup_time"),
  fromAddress: text("from_address").notNull(),
  toAddress: text("to_address").notNull(),
  roundTrip: boolean("round_trip").notNull().default(false),
  price: numeric("price", { precision: 10, scale: 2 }),
  driverOrConfirmation: text("driver_or_confirmation"),
  note: text("note"),
  outcome: rideOutcomeEnum("outcome"),
  ...outcomeSaid,
  ...recorded,
  ...voided,
});

export const financialAssistance = pgTable("financial_assistance", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  episodeId: uuid("episode_id").notNull().references(() => episodes.id),
  kind: financialAssistanceKindEnum("kind").notNull(),
  givenDate: date("given_date").notNull(),
  amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
  paidTo: text("paid_to").notNull(),
  method: paymentMethodEnum("method").notNull(),
  reference: text("reference"),
  fundingSource: text("funding_source"),
  note: text("note"),
  // The receipt, one of the client's own uploaded documents.
  documentId: uuid("document_id").references(() => documents.id),
  ...recorded,
  ...voided,
});
