import { sql } from "drizzle-orm";
import { pgTable, uuid, text, timestamp, boolean, date } from "drizzle-orm/pg-core";
import { participants } from "./participants.js";
import { episodes } from "./episodes.js";
import { users } from "./users.js";
import { contactResultEnum, noteStatusEnum } from "./enums.js";
import { configListItems } from "./config-lists.js";
import { carePlanGoals } from "./care-plans.js";

// M5/M6: contact_result is structured so consecutive no-contacts can be
// counted without parsing free text. The 3rd consecutive no_contact
// triggers the exit-documentation prompt and, for Molina participants,
// a required disenrollment-warning letter — see
// docs/agent/invariants.md.
export const notes = pgTable("notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  episodeId: uuid("episode_id").notNull().references(() => episodes.id),
  authorId: uuid("author_id").notNull().references(() => users.id),
  contactResult: contactResultEnum("contact_result").notNull(),
  // The day the contact happened (migration 0018). M6 counts attempts in
  // this order. The database default is today in Pacific time, for rows
  // written outside the app; the app always sets it.
  serviceDate: date("service_date").notNull().default(sql`((now() AT TIME ZONE 'America/Los_Angeles')::date)`),
  body: text("body").notNull(),
  // Which note service the contact was for (migration 0020); none on notes
  // from before services were listed.
  serviceId: uuid("service_id").references(() => configListItems.id),
  // Which care plan goal the contact was for, if any (migration 0029).
  // Only a goal on the same stay's plan.
  goalId: uuid("goal_id").references(() => carePlanGoals.id),
  // U6: CHW supervisor / Program Manager approval, or Clinical Director
  // for APCC/ACSW intern notes.
  status: noteStatusEnum("status").notNull().default("pending_review"),
  // Whether the author's notes go to clinical review, fixed when it's
  // written (migration 0017).
  clinicalReview: boolean("clinical_review").notNull().default(false),
  reviewNote: text("review_note"),
  approvedById: uuid("approved_by_id").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
