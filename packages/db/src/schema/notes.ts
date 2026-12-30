import { sql } from "drizzle-orm";
import { pgTable, uuid, text, timestamp, boolean, date, integer, jsonb } from "drizzle-orm/pg-core";
import type { Answers, ClinicalNoteContent, ClinicalNoteForm, NoteContactDetails, NoteDraftContent } from "@nmbm/shared";
import { participants } from "./participants.js";
import { episodes } from "./episodes.js";
import { users } from "./users.js";
import { contactResultEnum, noteStatusEnum, serviceContactMethodEnum } from "./enums.js";
import { configListItems, noteTemplates } from "./config-lists.js";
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
  // The note template it was started from, if any (migration 0030).
  templateId: uuid("template_id").references(() => noteTemplates.id),
  // A clinical note (SOAP, DAP, GIRP): its form and its content, which is
  // the record. `body` is then the same note as text, rewritten from the
  // content by the notes service each time it's saved, so everything that
  // reads a note's text reads a clinical one whole.
  clinicalForm: text("clinical_form").$type<ClinicalNoteForm>(),
  clinicalContent: jsonb("clinical_content").$type<ClinicalNoteContent>(),
  // A note from a built template (migration 0040): the version it was
  // written on and its answers, which are the record. `body` is written
  // from them, as for a clinical note. No reference to the versions
  // table here: notes.ts loads before it, and the database holds the key.
  templateVersionId: uuid("template_version_id"),
  templateAnswers: jsonb("template_answers").$type<Answers>(),
  // The time, how it was made, what it covered and who was there
  // (migration 0054). Null when nobody said.
  contactDetails: jsonb("contact_details").$type<NoteContactDetails>(),
  // Housing work (migration 0055): how long it took and how it was done.
  // Null on every other note, and on ones from before this.
  workMinutes: integer("work_minutes"),
  workMethod: serviceContactMethodEnum("work_method"),
  // Somebody decided it doesn't belong on the housing log, so it isn't put
  // back there on its own. Where it stands otherwise is worked out from
  // the authorizations, never stored.
  housingOffAt: timestamp("housing_off_at", { withTimezone: true }),
  housingOffById: uuid("housing_off_by_id").references(() => users.id),
  housingOffReason: text("housing_off_reason"),
  // U6: CHW supervisor / Program Manager approval, or Clinical Director
  // for APCC/ACSW intern notes.
  status: noteStatusEnum("status").notNull().default("pending_review"),
  // Whether the author's notes go to clinical review, fixed when it's
  // written (migration 0017).
  clinicalReview: boolean("clinical_review").notNull().default(false),
  // Written by clinical staff (the author held notes.clinical_staff) or
  // not, fixed when written (migration 0031). Null before that.
  authorClinical: boolean("author_clinical"),
  reviewNote: text("review_note"),
  approvedById: uuid("approved_by_id").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// What a note said before each change its author made (migration 0051):
// one row per version replaced, whole, with where it stood in review.
// Written with the change, in one transaction, and never altered.
export const noteRevisions = pgTable("note_revisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  noteId: uuid("note_id").notNull().references(() => notes.id),
  contactResult: contactResultEnum("contact_result").notNull(),
  serviceDate: date("service_date").notNull(),
  body: text("body").notNull(),
  serviceId: uuid("service_id").references(() => configListItems.id),
  goalId: uuid("goal_id").references(() => carePlanGoals.id),
  templateId: uuid("template_id").references(() => noteTemplates.id),
  clinicalForm: text("clinical_form").$type<ClinicalNoteForm>(),
  clinicalContent: jsonb("clinical_content").$type<ClinicalNoteContent>(),
  templateVersionId: uuid("template_version_id"),
  templateAnswers: jsonb("template_answers").$type<Answers>(),
  contactDetails: jsonb("contact_details").$type<NoteContactDetails>(),
  workMinutes: integer("work_minutes"),
  workMethod: serviceContactMethodEnum("work_method"),
  status: noteStatusEnum("status").notNull(),
  reviewNote: text("review_note"),
  approvedById: uuid("approved_by_id").references(() => users.id),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  replacedById: uuid("replaced_by_id").notNull().references(() => users.id),
  replacedAt: timestamp("replaced_at", { withTimezone: true }).notNull().defaultNow(),
});

// A note while it's being written (migration 0052), saved as its author
// types. Its author's alone, and not part of the record until they save
// it as a note: nothing else may read this table (modules/notes/drafts.ts).
export const noteDrafts = pgTable("note_drafts", {
  // Chosen by the page, so there's no separate request to start one.
  id: uuid("id").primaryKey(),
  authorId: uuid("author_id").notNull().references(() => users.id),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  // The submitted note being changed; null for a new one.
  noteId: uuid("note_id").references(() => notes.id),
  content: jsonb("content").$type<NoteDraftContent>().notNull(),
  revision: integer("revision").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  savedAt: timestamp("saved_at", { withTimezone: true }).notNull().defaultNow(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  submittedNoteId: uuid("submitted_note_id").references(() => notes.id),
  discardedAt: timestamp("discarded_at", { withTimezone: true }),
});
