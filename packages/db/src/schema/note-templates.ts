import { pgTable, uuid, text, integer, boolean, timestamp, jsonb } from "drizzle-orm/pg-core";
import type { AnswerValue, NoteFieldType, NoteTemplateItemKind, QuestionOption } from "@nmbm/shared";
import { users } from "./users.js";
import { noteTemplates } from "./config-lists.js";
import { formVersionStatusEnum } from "./enums.js";

// A built note template's versions (migration 0040). A note keeps the
// version it was written on; a published version never changes.
export const noteTemplateVersions = pgTable("note_template_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  templateId: uuid("template_id").notNull().references(() => noteTemplates.id),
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

export const noteTemplateItems = pgTable("note_template_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  versionId: uuid("version_id").notNull().references(() => noteTemplateVersions.id),
  stableId: uuid("stable_id").notNull(),
  sortOrder: integer("sort_order").notNull(),
  kind: text("kind").$type<NoteTemplateItemKind>().notNull(),
  questionType: text("question_type").$type<NoteFieldType>(),
  title: text("title").notNull(),
  body: text("body"),
  placeholder: text("placeholder"),
  required: boolean("required").notNull().default(false),
  options: jsonb("options").$type<QuestionOption[]>().notNull().default([]),
  // A grid's own questions, each answered from the options (0046).
  subquestions: jsonb("subquestions").$type<QuestionOption[]>().notNull().default([]),
  showIf: jsonb("show_if"),
  defaultValue: jsonb("default_value").$type<AnswerValue>(),
});
