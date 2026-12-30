import { pgTable, uuid, text, timestamp, date, jsonb } from "drizzle-orm/pg-core";
import type { CarePlanCoverage, CarePlanRecipient } from "@nmbm/shared";
import { participants } from "./participants.js";
import { episodes } from "./episodes.js";
import { users } from "./users.js";
import { carePlanStatusEnum, goalOutcomeEnum } from "./enums.js";
import { configListItems } from "./config-lists.js";

// M9/M10: goals with a review clock. `nextReviewDue` advances every 2
// weeks while status is not "closed" — the service layer owns computing
// that, not a stored generated column, since the cadence rule (M9) may
// still change per docs/DISCOVERY_FOLLOWUP.md.
export const carePlans = pgTable("care_plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  episodeId: uuid("episode_id").notNull().references(() => episodes.id),
  status: carePlanStatusEnum("status").notNull().default("draft"),
  // The overall picture of what the client needs. Named "goals" from
  // before goals were their own rows (care_plan_goals, migration 0029);
  // the column keeps its name because applied migrations are never edited
  // and a rename would break the release running during a deploy.
  goals: text("goals").notNull(),
  nextReviewDue: date("next_review_due"),
  // Why a plan was sent back, so the author can see it.
  reviewNote: text("review_note"),
  // U10: Clinical Director and Supervisor sign off.
  approvedById: uuid("approved_by_id").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  // The first approval (migration 0054), kept when a change to the plan
  // takes the current one off.
  firstApprovedById: uuid("first_approved_by_id").references(() => users.id),
  firstApprovedAt: timestamp("first_approved_at", { withTimezone: true }),
  coverage: jsonb("coverage").$type<CarePlanCoverage>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// The goals worked on under a plan (migration 0029), each tagged with one
// of NMBM's goal categories. Closed with an outcome when it's done, voided
// when it was added by mistake; never deleted, because notes point at it.
// Whether a goal is past its target date is derived, not stored.
export const carePlanGoals = pgTable("care_plan_goals", {
  id: uuid("id").primaryKey().defaultRandom(),
  carePlanId: uuid("care_plan_id").notNull().references(() => carePlans.id),
  categoryId: uuid("category_id").references(() => configListItems.id),
  title: text("title").notNull(),
  detail: text("detail"),
  targetDate: date("target_date"),
  // Set together when a person closes the goal; the database checks it.
  outcome: goalOutcomeEnum("outcome"),
  closedOn: date("closed_on"),
  closedById: uuid("closed_by_id").references(() => users.id),
  closingNote: text("closing_note"),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidedById: uuid("voided_by_id").references(() => users.id),
  voidReason: text("void_reason"),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Each time the plan was sent to, or gone over with, somebody (migration
// 0054). Voided, never deleted.
export const carePlanShares = pgTable("care_plan_shares", {
  id: uuid("id").primaryKey().defaultRandom(),
  carePlanId: uuid("care_plan_id").notNull().references(() => carePlans.id),
  sharedOn: date("shared_on").notNull(),
  recipients: text("recipients").array().$type<CarePlanRecipient[]>().notNull(),
  detail: text("detail"),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidedById: uuid("voided_by_id").references(() => users.id),
  voidReason: text("void_reason"),
});
