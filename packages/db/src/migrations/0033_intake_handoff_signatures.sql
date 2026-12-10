-- Cameron (2026-12-09): "An intake is always necessary, add option for
-- both types of signatures, and make the intake also doable via the
-- kiosk or a link."
--
-- An intake can now be under way: opened with the stay and filled in
-- later by the participant on the kiosk or from a link, or by staff on
-- the record after a readmission. Under way or finished is read from
-- completed_at; nothing stores a status.

-- Who opened it, and who finished it. Finished by the participant names
-- no one, the way a 'self' form's answers name no one.
ALTER TABLE "intakes" ADD COLUMN "started_by_id" uuid REFERENCES "users"("id");
ALTER TABLE "intakes" ADD COLUMN "completed_at" timestamptz;
-- 'staff' fills it in with the participant; 'self' is the participant
-- on the kiosk or from a link. Staff can still finish a 'self' one with
-- them, which ends the kiosk code or link.
ALTER TABLE "intakes" ADD COLUMN "mode" text NOT NULL DEFAULT 'staff';
UPDATE "intakes" SET "started_by_id" = "recorded_by_id", "completed_at" = "recorded_at";
ALTER TABLE "intakes" ALTER COLUMN "started_by_id" SET NOT NULL;
ALTER TABLE "intakes" ALTER COLUMN "recorded_by_id" DROP NOT NULL;
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_mode" CHECK ("mode" IN ('staff', 'self'));
ALTER TABLE "intakes" ADD CONSTRAINT "intakes_recorded_when_complete"
  CHECK ("recorded_by_id" IS NULL OR "completed_at" IS NOT NULL);

-- A consent can ask for a signature: typed, drawn, or whichever the
-- participant prefers. 'none' keeps every consent already published as
-- it was.
ALTER TABLE "intake_items" ADD COLUMN "signature" text NOT NULL DEFAULT 'none';
ALTER TABLE "intake_items" ADD CONSTRAINT "intake_items_signature"
  CHECK ("signature" IN ('none', 'typed', 'drawn', 'either') AND ("signature" = 'none' OR "kind" = 'consent'));

-- One signature per consent on an intake. A drawn one is a small PNG,
-- kept in the row rather than in storage: it is part of the consent,
-- read with it, and a few kilobytes.
CREATE TABLE "intake_signatures" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "intake_id" uuid NOT NULL REFERENCES "intakes"("id"),
  "item_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "typed_name" text,
  "image" bytea,
  "signed_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "intake_signatures_one_per_item" UNIQUE ("intake_id", "item_id"),
  CONSTRAINT "intake_signatures_kind" CHECK (
    ("kind" = 'typed' AND "typed_name" IS NOT NULL AND "image" IS NULL)
    OR ("kind" = 'drawn' AND "image" IS NOT NULL AND "typed_name" IS NULL)
  )
);

-- A file the participant uploaded themselves has no staff member to
-- name, and only an intake takes one.
ALTER TABLE "documents" ALTER COLUMN "uploaded_by_id" DROP NOT NULL;
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploader"
  CHECK ("uploaded_by_id" IS NOT NULL OR "intake_id" IS NOT NULL);

-- The kiosk and the participant's link open an intake as well as a
-- form: exactly one of the two. One code and link space for both, so a
-- code can never name two things, and one count of wrong codes.
ALTER TABLE "assessment_kiosk_sessions" ALTER COLUMN "assessment_id" DROP NOT NULL;
ALTER TABLE "assessment_kiosk_sessions" ADD COLUMN "intake_id" uuid REFERENCES "intakes"("id");
ALTER TABLE "assessment_kiosk_sessions" ADD CONSTRAINT "kiosk_one_target"
  CHECK (num_nonnulls("assessment_id", "intake_id") = 1);
CREATE UNIQUE INDEX "assessment_kiosk_sessions_one_open_intake"
  ON "assessment_kiosk_sessions" ("intake_id")
  WHERE "ended_at" IS NULL AND "submitted_at" IS NULL;

ALTER TABLE "assessment_links" ALTER COLUMN "assessment_id" DROP NOT NULL;
ALTER TABLE "assessment_links" ADD COLUMN "intake_id" uuid REFERENCES "intakes"("id");
ALTER TABLE "assessment_links" ADD CONSTRAINT "links_one_target"
  CHECK (num_nonnulls("assessment_id", "intake_id") = 1);
CREATE UNIQUE INDEX "assessment_links_one_live_intake"
  ON "assessment_links" ("intake_id")
  WHERE "revoked_at" IS NULL AND "submitted_at" IS NULL AND "locked_at" IS NULL;
