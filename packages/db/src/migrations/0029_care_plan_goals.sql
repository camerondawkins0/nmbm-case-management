-- Goals under a care plan. The plan's own text stays the overall picture
-- of what the client needs; each goal is one thing being worked on, with
-- a category from Settings so the plan reads at a glance, and a contact
-- note can say which goal it was for.
--
-- Numbered 0029 with a journal "when" after 0028 (the secondary case
-- manager), which is being built at the same time: Drizzle skips a
-- migration older than the last one applied, so 0028 merges first.
--
-- Nothing is deleted. A finished goal is closed with an outcome; one
-- added by mistake is voided with a reason, and the notes that name it
-- keep naming it.
CREATE TYPE "care_plan_goal_outcome" AS ENUM ('met', 'partly_met', 'not_met', 'no_longer_needed');

CREATE TABLE "care_plan_goals" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "care_plan_id" uuid NOT NULL REFERENCES "care_plans"("id"),
  "category_id" uuid REFERENCES "config_list_items"("id"),
  "title" text NOT NULL,
  "detail" text,
  "target_date" date,
  "outcome" "care_plan_goal_outcome",
  "closed_on" date,
  "closed_by_id" uuid REFERENCES "users"("id"),
  "closing_note" text,
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "care_plan_goals_title" CHECK (btrim("title") <> ''),
  -- Closing is one decision: an outcome, the day and who, together.
  CONSTRAINT "care_plan_goals_closed" CHECK (
    ("outcome" IS NULL) = ("closed_on" IS NULL) AND ("outcome" IS NULL) = ("closed_by_id" IS NULL)
  ),
  CONSTRAINT "care_plan_goals_voided" CHECK (
    ("voided_at" IS NULL) = ("voided_by_id" IS NULL) AND ("voided_at" IS NULL) = ("void_reason" IS NULL)
  )
);
CREATE INDEX "care_plan_goals_plan" ON "care_plan_goals" ("care_plan_id");

ALTER TABLE "notes" ADD COLUMN "goal_id" uuid REFERENCES "care_plan_goals"("id");
CREATE INDEX "notes_goal" ON "notes" ("goal_id") WHERE "goal_id" IS NOT NULL;

-- Goal categories are a Settings list.
ALTER TABLE "config_list_items" DROP CONSTRAINT "config_list_items_list_key_check";
ALTER TABLE "config_list_items" ADD CONSTRAINT "config_list_items_list_key_check" CHECK ("list_key" IN (
  'note_services', 'referral_services', 'referral_partners', 'consent_forms',
  'housing_agreements', 'housing_referral_sources', 'housing_target_populations', 'housing_exit_outcomes',
  'partner_referral_needs', 'care_plan_goal_categories'
));
