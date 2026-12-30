import { pgTable, uuid, text, date, timestamp, bigint } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./users.js";
import { payerEnum } from "./enums.js";
import { configListItems } from "./config-lists.js";

// M1: internal name stays `participants` regardless of whether NMBM
// settles on "Client" or "Case" for the UI label — see
// @nmbm/shared/labels.ts.
export const participants = pgTable("participants", {
  id: uuid("id").primaryKey().defaultRandom(),
  // The client ID (migration 0035): drawn from a sequence when the record
  // is made, never written by the app. `clientId` is the same number as
  // people read it, NMBM-0001, written by the database from it.
  clientNumber: bigint("client_number", { mode: "number" })
    .notNull()
    .default(sql`nextval('"participants_client_number_seq"')`),
  clientId: text("client_id")
    .notNull()
    .generatedAlwaysAs(sql`'NMBM-' || lpad("client_number"::text, greatest(4, length("client_number"::text)), '0')`),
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
  // Another agency's or funder's number for the person, typed by staff.
  externalId: text("external_id"),
  // The plan's prior authorization number (migration 0036). Seen only
  // with participants.prior_auth.view, as External ID is only with
  // participants.external_id.view.
  priorAuthorizationNumber: text("prior_authorization_number"),
  emergencyContactName: text("emergency_contact_name"),
  emergencyContactPhone: text("emergency_contact_phone"),
  emergencyContactRelationship: text("emergency_contact_relationship"),
  // Migration 0054.
  primaryCareName: text("primary_care_name"),
  primaryCarePhone: text("primary_care_phone"),
  // Recorded that the client has nobody they want involved: not the same as
  // nobody having asked.
  noSupportPeopleAt: timestamp("no_support_people_at", { withTimezone: true }),
  noSupportPeopleById: uuid("no_support_people_by_id").references(() => users.id),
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

// A tag on a client: the contract or funded program they're served under
// (migration 0034). The tags are a Settings list (`client_tags` in
// config_list_items). The days are optional; whether a tag is current is
// worked out from them and today, never stored. Removed, never deleted:
// the row keeps who added it, who removed it and when.
export const participantTags = pgTable("participant_tags", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  tagId: uuid("tag_id").notNull().references(() => configListItems.id),
  startsOn: date("starts_on"),
  endsOn: date("ends_on"),
  addedById: uuid("added_by_id").notNull().references(() => users.id),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  updatedById: uuid("updated_by_id").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedById: uuid("removed_by_id").references(() => users.id),
});
