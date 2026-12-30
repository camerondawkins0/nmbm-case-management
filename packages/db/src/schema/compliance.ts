import { pgTable, uuid, text, timestamp } from "drizzle-orm/pg-core";
import type { ReportTopic } from "@nmbm/shared";
import { users } from "./users.js";
import { participants } from "./participants.js";
import { consents } from "./consents.js";
import { assessmentForms } from "./assessments.js";
import { intakeForms } from "./intake-forms.js";
import { configListItems } from "./config-lists.js";

// The people a client wants involved in their care (migration 0054).
// Whether the release behind one still stands is read from the consent.
export const supportPeople = pgTable("support_people", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  name: text("name").notNull(),
  relationship: text("relationship"),
  phone: text("phone"),
  consentId: uuid("consent_id").references(() => consents.id),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedById: uuid("removed_by_id").references(() => users.id),
});

// Which of NMBM's forms, questions and referral services answer which of
// the compliance report's (migration 0054). A question by its stable id,
// so it's the same question on every version of its form.
export const complianceSources = pgTable("compliance_sources", {
  id: uuid("id").primaryKey().defaultRandom(),
  topic: text("topic").$type<ReportTopic>().notNull(),
  formId: uuid("form_id").references(() => assessmentForms.id),
  intakeFormId: uuid("intake_form_id").references(() => intakeForms.id),
  questionId: uuid("question_id"),
  serviceId: uuid("service_id").references(() => configListItems.id),
  addedById: uuid("added_by_id").notNull().references(() => users.id),
  addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  removedAt: timestamp("removed_at", { withTimezone: true }),
  removedById: uuid("removed_by_id").references(() => users.id),
});
