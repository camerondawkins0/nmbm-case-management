-- First outreach on referrals (NMBM, December 2026, from the health
-- plans' ECM audit): was the person reached out to within 72 hours of the
-- referral? That needs three things the referral didn't hold: the time it
-- came in, not only the day; whether the plan marked it urgent; and each
-- attempt to reach the person, with when it was made and how.
--
-- Whether outreach was on time is worked out when it's read, from these
-- (packages/shared/src/outreach.ts). Nothing here stores the answer.
--
-- received_at is null on every referral from before this migration: the
-- time was never written down, so those aren't checked rather than
-- checked against a guess.
--
-- Additive only: new columns, all nullable, and a new table. The release
-- before this one never reads them. Numbered 0053 with a journal "when"
-- after 0052 (note drafts, PR 69, in production).
CREATE TYPE "referral_priority" AS ENUM ('routine', 'urgent');
CREATE TYPE "outreach_method" AS ENUM ('phone', 'text', 'email', 'mail', 'in_person');

ALTER TABLE "incoming_referrals"
  ADD COLUMN "received_at" timestamptz,
  ADD COLUMN "priority" "referral_priority",
  -- The plan's own dates, off its referral: when it referred the person,
  -- and when it assigned them to NMBM.
  ADD COLUMN "plan_referral_date" date,
  ADD COLUMN "plan_assigned_date" date,
  -- Why the first outreach missed its deadline, once somebody has said.
  ADD COLUMN "late_reason" text,
  ADD COLUMN "late_reason_by_id" uuid REFERENCES "users"("id"),
  ADD COLUMN "late_reason_at" timestamptz,
  ADD CONSTRAINT "incoming_referral_late_reason" CHECK (("late_reason" IS NULL) = ("late_reason_by_id" IS NULL) AND ("late_reason" IS NULL) = ("late_reason_at" IS NULL)),
  ADD CONSTRAINT "incoming_referral_plan_dates" CHECK ("plan_assigned_date" >= "plan_referral_date");

CREATE TABLE "referral_outreach" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "referral_id" uuid NOT NULL REFERENCES "incoming_referrals"("id"),
  "attempted_at" timestamptz NOT NULL,
  "method" "outreach_method" NOT NULL,
  "reached" boolean NOT NULL,
  "note" text,
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  -- A contact is written down after it happens, never before.
  CONSTRAINT "referral_outreach_happened" CHECK ("attempted_at" <= "created_at" + interval '1 minute'),
  CONSTRAINT "referral_outreach_void" CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL) AND ("voided_at" IS NULL) = ("voided_by_id" IS NULL))
);
CREATE INDEX "referral_outreach_referral_idx" ON "referral_outreach" ("referral_id", "attempted_at");
