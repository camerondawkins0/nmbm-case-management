-- Clinical note forms: SOAP, DAP and GIRP, from the Word templates NMBM's
-- clinicians used. The forms themselves are fixed in @nmbm/shared
-- (clinical-notes.ts); the administrator offers one by making a note
-- template with that form, and stops offering it by retiring the template.
--
-- Numbered 0030 with a journal "when" after 0029 (care plan goals), which
-- is still open beside this: Drizzle skips a migration older than the last
-- one applied, so 0028 and 0029 merge first.
--
-- Only additions and a relaxed check, so the code from before this deploy
-- runs against it unchanged for the length of the deploy.

-- Which form a template opens. Null is a plain text template, as before.
ALTER TABLE "note_templates" ADD COLUMN "form" text CHECK ("form" IN ('soap', 'dap', 'girp'));

-- A form template has no text of its own: the note is written section by
-- section. A text template still needs some.
ALTER TABLE "note_templates" DROP CONSTRAINT "note_templates_body_check";
ALTER TABLE "note_templates" ADD CONSTRAINT "note_templates_body" CHECK (
  length("body") <= 4000
  AND CASE WHEN "form" IS NULL THEN length(btrim("body")) >= 1 ELSE "body" = '' END
);
-- A clinical form records a session that happened.
ALTER TABLE "note_templates" ADD CONSTRAINT "note_templates_form_contacted" CHECK ("form" IS NULL OR "contact_result" IS DISTINCT FROM 'no_contact');

-- On the note: the template it was started from, and for a clinical note
-- its form and content. The content is the record; the body is the same
-- note as text, written from it by the server whenever it is saved.
ALTER TABLE "notes" ADD COLUMN "template_id" uuid REFERENCES "note_templates"("id");
ALTER TABLE "notes" ADD COLUMN "clinical_form" text CHECK ("clinical_form" IN ('soap', 'dap', 'girp'));
ALTER TABLE "notes" ADD COLUMN "clinical_content" jsonb;
ALTER TABLE "notes" ADD CONSTRAINT "notes_clinical_content" CHECK (("clinical_form" IS NULL) = ("clinical_content" IS NULL));
ALTER TABLE "notes" ADD CONSTRAINT "notes_clinical_from_template" CHECK ("clinical_form" IS NULL OR "template_id" IS NOT NULL);
ALTER TABLE "notes" ADD CONSTRAINT "notes_clinical_contacted" CHECK ("clinical_form" IS NULL OR "contact_result" = 'contacted');
