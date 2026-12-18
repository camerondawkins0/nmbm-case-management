import { pgTable, uuid, text, integer, boolean, timestamp, jsonb, customType } from "drizzle-orm/pg-core";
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
  // Autosave (migration 0042): up by one on every save of a draft, so
  // a save made from an older revision is refused instead of
  // overwriting someone else's (lib/draft-saves.ts).
  revision: integer("revision").notNull().default(0),
  savedAt: timestamp("saved_at", { withTimezone: true }),
  savedById: uuid("saved_by_id").references(() => users.id),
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
  // A grid's own questions, each answered from the options (0046).
  subquestions: jsonb("subquestions").$type<QuestionOption[]>().notNull().default([]),
  showIf: jsonb("show_if"),
  consentType: consentTypeEnum("consent_type"),
  // Consents only (migration 0033): none, typed, drawn or either.
  signature: text("signature").notNull().default("none"),
});

export const intakes = pgTable("intakes", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  episodeId: uuid("episode_id").notNull().references(() => episodes.id),
  versionId: uuid("version_id").notNull().references(() => intakeFormVersions.id),
  answers: jsonb("answers").$type<Answers>().notNull().default({}),
  // Who finished it; null while under way, and when the participant
  // finished it on the kiosk or from a link (migration 0033).
  recordedById: uuid("recorded_by_id").references(() => users.id),
  // When it was opened.
  recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  startedById: uuid("started_by_id").notNull().references(() => users.id),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  mode: text("mode").$type<"staff" | "self">().notNull().default("staff"),
});

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const intakeSignatures = pgTable("intake_signatures", {
  id: uuid("id").primaryKey().defaultRandom(),
  intakeId: uuid("intake_id").notNull().references(() => intakes.id),
  itemId: uuid("item_id").notNull(),
  kind: text("kind").$type<"typed" | "drawn">().notNull(),
  typedName: text("typed_name"),
  image: bytea("image"),
  signedAt: timestamp("signed_at", { withTimezone: true }).notNull().defaultNow(),
});
