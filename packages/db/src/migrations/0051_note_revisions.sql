-- What a note said before each change its author made (Cameron,
-- 2026-12-22: every part of a submitted note can be edited, an approved
-- one included). The note row holds what it says now; the version it
-- replaced is kept here whole, approval included, so editing a clinical
-- record never loses what somebody read, signed or billed.
CREATE TABLE "note_revisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "note_id" uuid NOT NULL REFERENCES "notes"("id"),
  "contact_result" "contact_result" NOT NULL,
  "service_date" date NOT NULL,
  "body" text NOT NULL,
  "service_id" uuid REFERENCES "config_list_items"("id"),
  "goal_id" uuid REFERENCES "care_plan_goals"("id"),
  "template_id" uuid REFERENCES "note_templates"("id"),
  "clinical_form" text,
  "clinical_content" jsonb,
  "template_version_id" uuid REFERENCES "note_template_versions"("id"),
  "template_answers" jsonb,
  -- Where the replaced version stood in review.
  "status" "note_status" NOT NULL,
  "review_note" text,
  "approved_by_id" uuid REFERENCES "users"("id"),
  "approved_at" timestamptz,
  "replaced_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "replaced_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX "note_revisions_note" ON "note_revisions" ("note_id", "replaced_at");
