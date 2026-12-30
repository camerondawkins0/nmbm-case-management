import { pgTable, uuid, text, timestamp, integer, boolean, type AnyPgColumn } from "drizzle-orm/pg-core";
import { users } from "./users.js";
import { consentTypeEnum, contactResultEnum, housingActivityEnum } from "./enums.js";
import type { ClinicalNoteForm, CsService } from "@nmbm/shared";

// The lists other pages offer, kept by NMBM's administrator (migration
// 0020). Which lists exist, and what each is for, is in @nmbm/shared
// (CONFIG_LISTS). Retired, never deleted: a retired item still names what
// it named on the records that used it.
export const configListItems = pgTable("config_list_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  listKey: text("list_key").notNull(),
  // Note services only: the service this is a subcategory of (migration
  // 0049). One level deep, which the database checks.
  parentId: uuid("parent_id").references((): AnyPgColumn => configListItems.id),
  label: text("label").notNull(),
  description: text("description"),
  // Consent forms only: which kind of consent the form is.
  consentType: consentTypeEnum("consent_type"),
  // Housing exit outcomes only: what the outcome counts as in the
  // quarterly figures (EXIT_OUTCOME_COUNTS). Migration 0022.
  exitCounts: text("exit_counts").array(),
  // Note services only: notes for it count as housing work (migration
  // 0055), under one of these Community Supports, logged as this activity.
  // Both or neither.
  housingServices: text("housing_services").array().$type<CsService[]>(),
  housingActivity: housingActivityEnum("housing_activity"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedById: uuid("updated_by_id").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  retiredById: uuid("retired_by_id").references(() => users.id),
});

// A named starting point for a note: choosing one fills in the text, and
// the service and outcome when it has them.
export const noteTemplates = pgTable("note_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  body: text("body").notNull(),
  serviceId: uuid("service_id").references(() => configListItems.id),
  contactResult: contactResultEnum("contact_result"),
  // A clinical form (SOAP, DAP, GIRP) instead of text (migration 0030):
  // the body is then empty. Fixed when the template is made.
  form: text("form").$type<ClinicalNoteForm>(),
  // Built in Settings from fields, with versions (migration 0040): the
  // body is then empty, as for a form. Fixed when the template is made.
  built: boolean("built").notNull().default(false),
  description: text("description"),
  // Who it's offered to (migration 0040), on every kind of template.
  // Empty arrays mean everyone / every record.
  roleIds: uuid("role_ids").array().notNull().default([]),
  tagIds: uuid("tag_ids").array().notNull().default([]),
  clinicalStaffOnly: boolean("clinical_staff_only").notNull().default(false),
  goalRequired: boolean("goal_required").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  createdById: uuid("created_by_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedById: uuid("updated_by_id").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  retiredById: uuid("retired_by_id").references(() => users.id),
});
