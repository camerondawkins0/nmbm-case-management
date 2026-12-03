import { pgTable, uuid, text, integer, timestamp, date, numeric, boolean } from "drizzle-orm/pg-core";
import { participants } from "./participants.js";
import { users } from "./users.js";
import { configListItems } from "./config-lists.js";
import { housingBedTypeEnum, housingStayStateEnum } from "./enums.js";

// Interim housing: houses, rooms and beds, and who is in which bed for
// how long (migration 0022, which holds the checks). Ported from the WSL
// system's Dante's Place board. Occupancy is never stored: a bed is
// taken when a stay covers today. Rows that record what somebody did are
// voided, never deleted; the house itself is retired.
const voided = {
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidedById: uuid("voided_by_id").references(() => users.id),
  voidReason: text("void_reason"),
};

// A house. Modeled as one of several from the start, so a second house is
// a row rather than a column of nulls and a rewrite of every figure.
export const housingSites = pgTable("housing_sites", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  active: boolean("active").notNull().default(true),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const housingRooms = pgTable("housing_rooms", {
  id: uuid("id").primaryKey().defaultRandom(),
  siteId: uuid("site_id").notNull().references(() => housingSites.id),
  name: text("name").notNull(),
  // The standard rate. Fills in a new placement, and is deliberately not
  // read after that: a change mustn't rewrite what a resident agreed to.
  monthlyRent: numeric("monthly_rent", { precision: 10, scale: 2 }),
  sortOrder: integer("sort_order").notNull().default(0),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const housingBeds = pgTable("housing_beds", {
  id: uuid("id").primaryKey().defaultRandom(),
  roomId: uuid("room_id").notNull().references(() => housingRooms.id),
  label: text("label").notNull(),
  // Emergency, transitional or interim (migration 0023).
  bedType: housingBedTypeEnum("bed_type").notNull().default("interim"),
  sortOrder: integer("sort_order").notNull().default(0),
  // Retired for good. A bed out for a fortnight is an outage, not this.
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// A bed out of service for a while. The tracker the WSL board replaced
// typed each month's bed count by hand, with no record of which bed went
// down or why; as dated outages the count is derived and the reason kept.
export const housingBedOutages = pgTable("housing_bed_outages", {
  id: uuid("id").primaryKey().defaultRandom(),
  bedId: uuid("bed_id").notNull().references(() => housingBeds.id),
  startsOn: date("starts_on").notNull(),
  // The day it's back. Null while it's still down.
  endsOn: date("ends_on"),
  reason: text("reason"),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  ...voided,
});

// One client in one bed for one span of time. A stay always names a
// client: the resident is the same person as the case file, so their
// notes, care plan and documents are on one record.
export const housingStays = pgTable("housing_stays", {
  id: uuid("id").primaryKey().defaultRandom(),
  bedId: uuid("bed_id").notNull().references(() => housingBeds.id),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  entryDate: date("entry_date").notNull(),
  // Null while they're still in the bed.
  exitDate: date("exit_date"),
  state: housingStayStateEnum("state").notNull().default("active"),
  // The kind of bed they were placed in, kept with the placement so a bed
  // reclassified later doesn't rewrite what past stays counted as. Follows
  // the bed while they're still in it. Null only on a row written by the
  // previous release during a deploy; read through the bed's type then.
  bedType: housingBedTypeEnum("bed_type"),
  // What this resident pays a month: the room's rate at placement unless
  // somebody said otherwise, and changed after on a sliding scale.
  monthlyRent: numeric("monthly_rent", { precision: 10, scale: 2 }),
  agreementId: uuid("agreement_id").references(() => configListItems.id),
  referralSourceId: uuid("referral_source_id").references(() => configListItems.id),
  targetPopulationId: uuid("target_population_id").references(() => configListItems.id),
  // Null is "nobody has asked", which isn't "no".
  enrolledInEducation: boolean("enrolled_in_education"),
  servicePlanCompleted: boolean("service_plan_completed"),
  exitOutcomeId: uuid("exit_outcome_id").references(() => configListItems.id),
  vacancyReason: text("vacancy_reason"),
  notes: text("notes"),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  ...voided,
});

// A 90-day or 6-month review that was done. When one is due is worked out
// from the stay's entry date, not stored.
export const housingStayReviews = pgTable("housing_stay_reviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  stayId: uuid("stay_id").notNull().references(() => housingStays.id),
  dayOffset: integer("day_offset").notNull(),
  completedOn: date("completed_on").notNull(),
  note: text("note").notNull(),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  ...voided,
});

// A 30/60/90-day call after somebody left that was made. When one is due
// is worked out from the exit date.
export const housingStayFollowUps = pgTable("housing_stay_follow_ups", {
  id: uuid("id").primaryKey().defaultRandom(),
  stayId: uuid("stay_id").notNull().references(() => housingStays.id),
  dayOffset: integer("day_offset").notNull(),
  completedOn: date("completed_on").notNull(),
  stillHoused: boolean("still_housed").notNull(),
  note: text("note"),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  ...voided,
});

// A month's narrative, and the hand-set bed count for a month that can't
// be rebuilt from beds and outages.
export const housingMonthNotes = pgTable("housing_month_notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  siteId: uuid("site_id").notNull().references(() => housingSites.id),
  month: date("month").notNull(),
  narrative: text("narrative"),
  totalBedsOverride: integer("total_beds_override"),
  updatedById: uuid("updated_by_id").notNull().references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
