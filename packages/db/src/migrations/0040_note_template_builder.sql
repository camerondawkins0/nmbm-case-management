-- Built note templates (Cameron, 2026-12-15: "more robust note template
-- creation ... more granular capabilities"). A template can now be a
-- list of fields NMBM lay out in Settings: sections, questions,
-- information, required-when-shown and show-if rules, versioned like
-- the intake form. A note written from one keeps the version it was
-- written on and its answers; its body is the same note as text,
-- written from them by the server, as for a clinical note.
--
-- Every kind of template (text, clinical form, built) can now also be
-- offered only to some roles, only on records with some client tags,
-- only to clinical staff, and can require a care plan goal.
--
-- Additive, with one relaxed check: the release before this one runs
-- against it for the length of the deploy and never makes a built
-- template, so it never meets one.

ALTER TABLE "note_templates" ADD COLUMN "built" boolean NOT NULL DEFAULT false;
ALTER TABLE "note_templates" ADD COLUMN "description" text CHECK (length("description") <= 500);
ALTER TABLE "note_templates" ADD COLUMN "role_ids" uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE "note_templates" ADD COLUMN "tag_ids" uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE "note_templates" ADD COLUMN "clinical_staff_only" boolean NOT NULL DEFAULT false;
ALTER TABLE "note_templates" ADD COLUMN "goal_required" boolean NOT NULL DEFAULT false;

-- Cameron, 2026-12-15, from staff feedback: the clinical forms (SOAP,
-- DAP, GIRP) are for clinical staff only, reversing the 2026-12-07 "anyone
-- can use them". Set on the ones offered now; Settings can untick it.
UPDATE "note_templates" SET "clinical_staff_only" = true WHERE "form" IS NOT NULL;

-- A template is text, a clinical form, or built: never two. Only a text
-- template has text of its own.
ALTER TABLE "note_templates" ADD CONSTRAINT "note_templates_built_not_form" CHECK (NOT ("built" AND "form" IS NOT NULL));
ALTER TABLE "note_templates" DROP CONSTRAINT "note_templates_body";
ALTER TABLE "note_templates" ADD CONSTRAINT "note_templates_body" CHECK (
  length("body") <= 4000
  AND CASE WHEN "form" IS NULL AND NOT "built" THEN length(btrim("body")) >= 1 ELSE "body" = '' END
);

CREATE TABLE "note_template_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "template_id" uuid NOT NULL REFERENCES "note_templates"("id"),
  "version_number" integer NOT NULL CHECK ("version_number" >= 1),
  "status" "form_version_status" NOT NULL DEFAULT 'draft',
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "published_by_id" uuid REFERENCES "users"("id"),
  "published_at" timestamptz,
  CONSTRAINT "note_template_versions_number" UNIQUE ("template_id", "version_number"),
  CONSTRAINT "note_template_versions_published" CHECK (("status" = 'published') = ("published_at" IS NOT NULL) AND ("published_at" IS NULL) = ("published_by_id" IS NULL))
);
-- One draft at a time, as for the forms and the intake.
CREATE UNIQUE INDEX "note_template_versions_one_draft" ON "note_template_versions" ("template_id") WHERE "status" = 'draft';

CREATE TABLE "note_template_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "version_id" uuid NOT NULL REFERENCES "note_template_versions"("id"),
  "stable_id" uuid NOT NULL,
  "sort_order" integer NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('section', 'question', 'info')),
  "question_type" text CHECK ("question_type" IN ('short_text', 'long_text', 'single_choice', 'multi_choice', 'yes_no', 'date', 'number', 'time')),
  "title" text NOT NULL,
  "body" text,
  "placeholder" text,
  "required" boolean NOT NULL DEFAULT false,
  "options" jsonb NOT NULL DEFAULT '[]',
  "show_if" jsonb,
  "default_value" jsonb,
  CONSTRAINT "note_template_items_stable" UNIQUE ("version_id", "stable_id"),
  CONSTRAINT "note_template_items_question_type" CHECK (("kind" = 'question') = ("question_type" IS NOT NULL))
);
CREATE INDEX "note_template_items_version" ON "note_template_items" ("version_id", "sort_order");

-- On the note: the version it was written on and its answers. Both or
-- neither, and only on a note from a template.
ALTER TABLE "notes" ADD COLUMN "template_version_id" uuid REFERENCES "note_template_versions"("id");
ALTER TABLE "notes" ADD COLUMN "template_answers" jsonb;
ALTER TABLE "notes" ADD CONSTRAINT "notes_template_answers" CHECK (("template_version_id" IS NULL) = ("template_answers" IS NULL));
ALTER TABLE "notes" ADD CONSTRAINT "notes_template_version_from_template" CHECK ("template_version_id" IS NULL OR "template_id" IS NOT NULL);
ALTER TABLE "notes" ADD CONSTRAINT "notes_built_not_clinical" CHECK ("template_version_id" IS NULL OR "clinical_form" IS NULL);
