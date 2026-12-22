import { pgTable, uuid, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./users.js";
import { feedbackCategoryEnum, feedbackStatusEnum } from "./enums.js";

// NMBM has no dedicated IT/dev staff to triage this on their own
// (discovery M31) — every logged-in user can submit, triage happens
// externally. Status only ever moves forward; nothing here is deleted,
// per CLAUDE.md hard rule 1. See docs/SUPPORT.md for the review
// workflow this feeds.
export const feedbackItems = pgTable("feedback_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  submittedById: uuid("submitted_by_id").notNull().references(() => users.id),
  category: feedbackCategoryEnum("category").notNull(),
  subject: text("subject").notNull(),
  description: text("description").notNull(),
  status: feedbackStatusEnum("status").notNull().default("open"),
  resolutionNote: text("resolution_note"),
  resolvedById: uuid("resolved_by_id").references(() => users.id),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  // Whether the email about it went out (0048). Both empty: nobody was
  // chosen to receive one.
  emailedAt: timestamp("emailed_at", { withTimezone: true }),
  emailError: text("email_error"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Who is emailed when feedback is submitted. See migration 0048.
export const feedbackRecipients = pgTable("feedback_recipients", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(),
  addedById: uuid("added_by_id").notNull().references(() => users.id),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  removedById: uuid("removed_by_id").references(() => users.id),
  removedAt: timestamp("removed_at", { withTimezone: true }),
});
