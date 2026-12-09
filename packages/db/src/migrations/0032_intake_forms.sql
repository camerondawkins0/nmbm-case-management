-- The intake form (Cameron, 2026-12-08): NMBM's own intake, built in
-- Settings and versioned like the record's forms, with sections that can
-- be skipped and questions that appear depending on earlier answers,
-- uploads that land in the record's documents, and informed-consent text
-- that records a consent when agreed to.
--
-- Like the forms (0011), a published version never changes, and every
-- intake points at the version it was filled in on, so the consent text
-- somebody agreed to can always be read back word for word.
CREATE TYPE "intake_item_kind" AS ENUM ('section', 'question', 'document', 'consent', 'info');

CREATE TABLE "intake_forms" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" text NOT NULL,
  "description" text,
  -- Retired forms aren't offered at intake; past intakes stay.
  "active" boolean NOT NULL DEFAULT true,
  -- The one the new-client page opens with. A choice somebody made, so
  -- stored; at most one, and only an active form.
  "is_default" boolean NOT NULL DEFAULT false,
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "intake_forms_default_active" CHECK (NOT "is_default" OR "active")
);
CREATE UNIQUE INDEX "intake_forms_one_default" ON "intake_forms" ("is_default") WHERE "is_default";

CREATE TABLE "intake_form_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "form_id" uuid NOT NULL REFERENCES "intake_forms"("id"),
  "version_number" integer NOT NULL,
  "status" "form_version_status" NOT NULL DEFAULT 'draft',
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "published_by_id" uuid REFERENCES "users"("id"),
  "published_at" timestamptz,
  UNIQUE ("form_id", "version_number")
);
-- One draft at a time, for the reason given in 0011.
CREATE UNIQUE INDEX "intake_form_versions_one_draft"
  ON "intake_form_versions" ("form_id") WHERE "status" = 'draft';

CREATE TABLE "intake_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "version_id" uuid NOT NULL REFERENCES "intake_form_versions"("id"),
  -- The same item across versions; answers and rules key on it.
  "stable_id" uuid NOT NULL,
  "sort_order" integer NOT NULL,
  "kind" "intake_item_kind" NOT NULL,
  "question_type" "question_type",
  "title" text NOT NULL,
  -- Help text, or the whole text of a consent or of information.
  "body" text,
  "required" boolean NOT NULL DEFAULT false,
  "options" jsonb NOT NULL DEFAULT '[]',
  "show_if" jsonb,
  "consent_type" "consent_type",
  UNIQUE ("version_id", "stable_id"),
  CONSTRAINT "intake_items_question_type" CHECK (("kind" = 'question') = ("question_type" IS NOT NULL)),
  CONSTRAINT "intake_items_consent_type" CHECK (("kind" = 'consent') = ("consent_type" IS NOT NULL))
);
CREATE INDEX "intake_items_version" ON "intake_items" ("version_id", "sort_order");

-- One filled-in intake form: the answers to the items that showed, keyed
-- by stable id. One per stay: admission writes it in the same
-- transaction as the episode, and a stay admitted without one can have
-- it completed afterward, once.
CREATE TABLE "intakes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "episode_id" uuid NOT NULL REFERENCES "episodes"("id"),
  "version_id" uuid NOT NULL REFERENCES "intake_form_versions"("id"),
  "answers" jsonb NOT NULL DEFAULT '{}',
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "recorded_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "intakes_one_per_stay" UNIQUE ("episode_id")
);
CREATE INDEX "intakes_participant" ON "intakes" ("participant_id");

-- What came from an intake: the consents agreed to and the files
-- uploaded, each with the item that asked for it. Null on everything
-- recorded the ordinary way.
ALTER TABLE "consents" ADD COLUMN "intake_id" uuid REFERENCES "intakes"("id");
ALTER TABLE "consents" ADD COLUMN "intake_item_id" uuid;
ALTER TABLE "documents" ADD COLUMN "intake_id" uuid REFERENCES "intakes"("id");
ALTER TABLE "documents" ADD COLUMN "intake_item_id" uuid;
ALTER TABLE "consents" ADD CONSTRAINT "consents_intake_item" CHECK (("intake_id" IS NULL) = ("intake_item_id" IS NULL));
ALTER TABLE "documents" ADD CONSTRAINT "documents_intake_item" CHECK (("intake_id" IS NULL) = ("intake_item_id" IS NULL));
