import { pgTable, uuid, text, integer, boolean, timestamp, jsonb } from "drizzle-orm/pg-core";
import type { Answers, QuestionOption } from "@nmbm/shared";
import { participants } from "./participants.js";
import { episodes } from "./episodes.js";
import { users } from "./users.js";
import { consentTypeEnum, formVersionStatusEnum, intakeItemKindEnum, questionTypeEnum } from "./enums.js";

// The intake form NMBM build in Settings (migration 0032). A form is
// what staff pick; its versions are what was actually asked.
export const intakeForms = pgTable("intake_forms", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  description: text("description"),
  active: boolean("active").notNull().default(true),
  isDefault: boolean("is_default").notNull().default(false),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const intakeFormVersions = pgTable("intake_form_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  formId: uuid("form_id").notNull().references(() => intakeForms.id),
  versionNumber: integer("version_number").notNull(),
  status: formVersionStatusEnum("status").notNull().default("draft"),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  publishedById: uuid("published_by_id").references(() => users.id),
  publishedAt: timestamp("published_at", { withTimezone: true }),
});

export const intakeItems = pgTable("intake_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  versionId: uuid("version_id").notNull().references(() => intakeFormVersions.id),
  stableId: uuid("stable_id").notNull(),
  sortOrder: integer("sort_order").notNull(),
  kind: intakeItemKindEnum("kind").notNull(),
  questionType: questionTypeEnum("question_type"),
  title: text("title").notNull(),
  body: text("body"),
  required: boolean("required").notNull().default(false),
  options: jsonb("options").$type<QuestionOption[]>().notNull().default([]),
  showIf: jsonb("show_if"),
  consentType: consentTypeEnum("consent_type"),
});

export const intakes = pgTable("intakes", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  episodeId: uuid("episode_id").notNull().references(() => episodes.id),
  versionId: uuid("version_id").notNull().references(() => intakeFormVersions.id),
  answers: jsonb("answers").$type<Answers>().notNull().default({}),
  recordedById: uuid("recorded_by_id").notNull().references(() => users.id),
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
});
