-- The compliance report (NMBM, December 2026): client records checked
-- against the questions the health plans audit ECM with. Cameron: "it
-- doesn't need to be a questionnaire ... it checks those questions against
-- the fields and contents of a client." So nothing here holds a result;
-- each is worked out when it's read (modules/compliance/report.ts). These
-- are the facts the record had no place for.
--
-- Additive only: new columns, nullable or with a default, and new tables.
-- The release before this one never reads them. Numbered 0054 with a
-- journal "when" after 0053 (first outreach, PR 78), which merges first.

-- How the plan sent a referral: one at a time as they come, or on its
-- monthly list. The plans expect more outreach on the first.
ALTER TABLE "incoming_referrals"
  ADD COLUMN "plan_feed" text,
  ADD CONSTRAINT "incoming_referral_plan_feed" CHECK ("plan_feed" IN ('daily', 'monthly'));

-- population: which of the state's populations of focus, from its list.
-- population_of_focus, typed before there was a list, stays as written.
ALTER TABLE "ecm_enrollments"
  ADD COLUMN "population" text,
  ADD COLUMN "plan_notified_on" date,
  ADD COLUMN "end_notified_on" date,
  ADD CONSTRAINT "ecm_enrollment_end_notified" CHECK ("end_notified_on" IS NULL OR "disenrollment_date" IS NOT NULL);

-- first_approved_at outlives the approval: changing an approved plan clears
-- approved_at, and with it the only date that said the plan was done on
-- time. coverage is, for each area and kind of support, whether the plan
-- covers it or the client doesn't need it.
ALTER TABLE "care_plans"
  ADD COLUMN "first_approved_at" timestamptz,
  ADD COLUMN "first_approved_by_id" uuid REFERENCES "users"("id"),
  ADD COLUMN "coverage" jsonb NOT NULL DEFAULT '{}'::jsonb;

-- From the audit log, which has every approval ever given, or the approval
-- the plan holds now if that's somehow missing from it.
UPDATE "care_plans" p
SET "first_approved_at" = a."created_at", "first_approved_by_id" = a."actor_user_id"
FROM (
  SELECT DISTINCT ON ("entity_id") "entity_id", "created_at", "actor_user_id"
  FROM "audit_log"
  WHERE "action" = 'care_plan.approved'
  ORDER BY "entity_id", "created_at"
) a
WHERE a."entity_id" = p."id";
UPDATE "care_plans"
SET "first_approved_at" = "approved_at", "first_approved_by_id" = "approved_by_id"
WHERE "approved_at" IS NOT NULL AND ("first_approved_at" IS NULL OR "first_approved_at" > "approved_at");

-- Each time a care plan was sent to, or gone over with, somebody.
CREATE TABLE "care_plan_shares" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "care_plan_id" uuid NOT NULL REFERENCES "care_plans"("id"),
  "shared_on" date NOT NULL,
  "recipients" text[] NOT NULL,
  "detail" text,
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  CONSTRAINT "care_plan_share_with_someone" CHECK (cardinality("recipients") > 0),
  CONSTRAINT "care_plan_share_void" CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL) AND ("voided_at" IS NULL) = ("voided_by_id" IS NULL))
);
CREATE INDEX "care_plan_share_plan_idx" ON "care_plan_shares" ("care_plan_id");

-- no_support_people_at: when somebody recorded that the client has nobody
-- they want involved, which isn't the same as nobody having asked.
ALTER TABLE "participants"
  ADD COLUMN "primary_care_name" text,
  ADD COLUMN "primary_care_phone" text,
  ADD COLUMN "no_support_people_at" timestamptz,
  ADD COLUMN "no_support_people_by_id" uuid REFERENCES "users"("id"),
  ADD CONSTRAINT "participant_no_support_people" CHECK (("no_support_people_at" IS NULL) = ("no_support_people_by_id" IS NULL));

-- The people a client wants involved in their care. consent_id is the
-- release that lets NMBM talk to them; whether it still does is worked out
-- from that form's own dates.
CREATE TABLE "support_people" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "name" text NOT NULL,
  "relationship" text,
  "phone" text,
  "consent_id" uuid REFERENCES "consents"("id"),
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "removed_at" timestamptz,
  "removed_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "support_person_removed" CHECK (("removed_at" IS NULL) = ("removed_by_id" IS NULL))
);
CREATE INDEX "support_person_participant_idx" ON "support_people" ("participant_id");

-- What a contact note says about the contact itself: the time, how it was
-- made, what it covered and who was there. Kept with each earlier version
-- of the note, like the rest of it.
ALTER TABLE "notes" ADD COLUMN "contact_details" jsonb;
ALTER TABLE "note_revisions" ADD COLUMN "contact_details" jsonb;

-- Which of NMBM's own forms and questions answer the audit's (Settings,
-- Compliance report). Held apart from the forms, by a question's stable id,
-- so choosing one needs no new version of a form and counts the answers
-- already given. Taken off, never deleted.
CREATE TABLE "compliance_sources" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "topic" text NOT NULL,
  "form_id" uuid REFERENCES "assessment_forms"("id"),
  "intake_form_id" uuid REFERENCES "intake_forms"("id"),
  "question_id" uuid,
  "service_id" uuid REFERENCES "config_list_items"("id"),
  "added_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "added_at" timestamptz NOT NULL DEFAULT now(),
  "removed_at" timestamptz,
  "removed_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "compliance_source_names_one" CHECK (num_nonnulls("form_id", "intake_form_id", "service_id") = 1),
  CONSTRAINT "compliance_source_question" CHECK ("question_id" IS NULL OR "service_id" IS NULL),
  CONSTRAINT "compliance_source_removed" CHECK (("removed_at" IS NULL) = ("removed_by_id" IS NULL))
);
CREATE UNIQUE INDEX "compliance_source_live" ON "compliance_sources"
  ("topic", "form_id", "intake_form_id", "question_id", "service_id") NULLS NOT DISTINCT
  WHERE "removed_at" IS NULL;
