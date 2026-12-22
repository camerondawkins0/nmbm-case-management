-- Sections, document uploads and information in the form builder
-- (Cameron, 2026-12-22): the form builder had only questions, where the
-- intake builder has had all of these since 0032.
--
-- A form's items stay in "assessment_questions" and keep its columns:
-- "prompt" is the heading, the document asked for or the information's
-- heading, and "help_text" the information's text. Every row already
-- there is a question, so nothing is rewritten; a published version's
-- "section" on each question is still read as it was written.
--
-- Safe under the release before this one: it always writes a "type" and
-- never a "kind", which leaves its rows questions, and it writes no
-- other kind. Text with a check rather than an enum, so another kind
-- later is one widened check.
ALTER TABLE "assessment_questions" ADD COLUMN "kind" text NOT NULL DEFAULT 'question'
  CONSTRAINT "assessment_questions_kind" CHECK ("kind" IN ('question', 'section', 'document', 'info'));
--> statement-breakpoint
ALTER TABLE "assessment_questions" ALTER COLUMN "type" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "assessment_questions" ADD CONSTRAINT "assessment_questions_type"
  CHECK (("kind" = 'question') = ("type" IS NOT NULL));
--> statement-breakpoint
-- A file uploaded on a form: which one, and the item that asked for it.
-- It's an ordinary document on the record otherwise.
ALTER TABLE "documents" ADD COLUMN "assessment_id" uuid REFERENCES "assessments"("id");
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "assessment_item_id" uuid;
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_assessment_item"
  CHECK (("assessment_id" IS NULL) = ("assessment_item_id" IS NULL) AND num_nonnulls("assessment_id", "intake_id") <= 1);
--> statement-breakpoint
CREATE INDEX "documents_assessment" ON "documents" ("assessment_id") WHERE "assessment_id" IS NOT NULL;
--> statement-breakpoint
-- The participant uploading on their own form (kiosk or link) has no
-- staff member to name, as on an intake (0033). Widened, never narrowed.
ALTER TABLE "documents" DROP CONSTRAINT "documents_uploader";
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploader"
  CHECK ("uploaded_by_id" IS NOT NULL OR "intake_id" IS NOT NULL OR "assessment_id" IS NOT NULL);
