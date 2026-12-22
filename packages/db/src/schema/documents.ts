import { pgTable, uuid, text, integer, timestamp } from "drizzle-orm/pg-core";
import { participants } from "./participants.js";
import { consents } from "./consents.js";
import { users } from "./users.js";
import { documentStatusEnum } from "./enums.js";

// Uploaded files on a participant's record. Bytes in Cloud Storage under
// an opaque key; see migration 0010 for the pending/uploaded/voided life.
export const documents = pgTable("documents", {
  id: uuid("id").primaryKey().defaultRandom(),
  participantId: uuid("participant_id").notNull().references(() => participants.id),
  consentId: uuid("consent_id").references(() => consents.id),
  description: text("description").notNull(),
  storageKey: text("storage_key").notNull().unique(),
  originalFilename: text("original_filename").notNull(),
  contentType: text("content_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  status: documentStatusEnum("status").notNull().default("pending"),
  // Null only for a file the participant uploaded on an intake
  // (migration 0033) or on their own form (0050).
  uploadedById: uuid("uploaded_by_id").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  uploadedAt: timestamp("uploaded_at", { withTimezone: true }),
  voidedById: uuid("voided_by_id").references(() => users.id),
  voidedAt: timestamp("voided_at", { withTimezone: true }),
  voidReason: text("void_reason"),
  // Set when it came from an intake form (migration 0032): the intake,
  // and the item that asked for it. No foreign key in Drizzle here, to
  // keep the schema files free of a cycle; the database has one.
  intakeId: uuid("intake_id"),
  intakeItemId: uuid("intake_item_id"),
  // The same for a form filled in on the record (migration 0050). A
  // file from a clinical form is clinical staff's only, like its answers.
  assessmentId: uuid("assessment_id"),
  assessmentItemId: uuid("assessment_item_id"),
});
