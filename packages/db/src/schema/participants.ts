import { pgTable, uuid, text, date, timestamp } from "drizzle-orm/pg-core";
import { users } from "./users.js";
import { payerEnum } from "./enums.js";

// M1: internal name stays `participants` regardless of whether NMBM
// settles on "Client" or "Case" for the UI label — see
// @nmbm/shared/labels.ts.
export const participants = pgTable("participants", {
  id: uuid("id").primaryKey().defaultRandom(),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  dateOfBirth: date("date_of_birth").notNull(),
  // M6: the Molina branch of the no-contact rule keys off this.
  payer: payerEnum("payer"),
  // Collected at intake and kept current on the record (migration 0018).
  phone: text("phone"),
  email: text("email"),
  addressLine1: text("address_line1"),
  addressLine2: text("address_line2"),
  city: text("city"),
  state: text("state"),
  postalCode: text("postal_code"),
  mediCalCin: text("medi_cal_cin"),
  planMemberId: text("plan_member_id"),
  emergencyContactName: text("emergency_contact_name"),
  emergencyContactPhone: text("emergency_contact_phone"),
  emergencyContactRelationship: text("emergency_contact_relationship"),
  detailsUpdatedAt: timestamp("details_updated_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// U5/M4: the currently-active named worker. History of prior assignments
// stays in this table too (rows aren't deleted on reassignment, just
// superseded — endedAt gets set).
export const assignments = pgTable("assignments", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  workerId: uuid("worker_id").notNull().references(() => users.id),
  assignedById: uuid("assigned_by_id").notNull().references(() => users.id),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
});

// An optional second case manager (migration 0028). Apart from
// `assignments` so that table keeps meaning "the case manager", one open
// row per client, for every reader that already relies on it.
export const secondaryAssignments = pgTable("secondary_assignments", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  workerId: uuid("worker_id").notNull().references(() => users.id),
  assignedById: uuid("assigned_by_id").notNull().references(() => users.id),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  endedById: uuid("ended_by_id").references(() => users.id),
});
