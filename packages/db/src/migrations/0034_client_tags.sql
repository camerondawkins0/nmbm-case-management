-- Client tags: the contract or funded program a client is served under.
-- The tags are a Settings list (client_tags); a row here is one tag on
-- one client, with the days it starts and ends when the contract has a
-- term. Whether a tag is current is worked out from those days and
-- today, never stored.
--
-- Numbered 0034 with a journal "when" after 0033 (intake hand-off and
-- signatures, PR 30), which is open at the same time: Drizzle skips a
-- migration older than the last one applied, so 0033 merges first.
--
-- Additive only: a new table and one more list key. The release before
-- this one runs against it during a deploy and never reads either.
--
-- Nothing is deleted. Removing a tag stamps who and when, and the row
-- stays for the audit trail and for reports of who was under what.
CREATE TABLE "participant_tags" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "tag_id" uuid NOT NULL REFERENCES "config_list_items"("id"),
  "starts_on" date,
  "ends_on" date,
  "added_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "added_at" timestamptz NOT NULL DEFAULT now(),
  "updated_by_id" uuid REFERENCES "users"("id"),
  "updated_at" timestamptz,
  "removed_at" timestamptz,
  "removed_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "participant_tags_dates" CHECK ("starts_on" IS NULL OR "ends_on" IS NULL OR "ends_on" >= "starts_on"),
  CONSTRAINT "participant_tags_removed" CHECK (("removed_at" IS NULL) = ("removed_by_id" IS NULL))
);
-- Overlapping periods of the same tag on one client are refused by the
-- service, under a lock on the client. This is the part of that rule the
-- database can hold without an extension: one open-ended period at a time.
CREATE UNIQUE INDEX "participant_tags_one_open_ended" ON "participant_tags" ("participant_id", "tag_id")
  WHERE "removed_at" IS NULL AND "ends_on" IS NULL;
CREATE INDEX "participant_tags_participant" ON "participant_tags" ("participant_id") WHERE "removed_at" IS NULL;
CREATE INDEX "participant_tags_tag" ON "participant_tags" ("tag_id") WHERE "removed_at" IS NULL;

-- Client tags are a Settings list.
ALTER TABLE "config_list_items" DROP CONSTRAINT "config_list_items_list_key_check";
ALTER TABLE "config_list_items" ADD CONSTRAINT "config_list_items_list_key_check" CHECK ("list_key" IN (
  'note_services', 'referral_services', 'referral_partners', 'consent_forms',
  'housing_agreements', 'housing_referral_sources', 'housing_target_populations', 'housing_exit_outcomes',
  'partner_referral_needs', 'care_plan_goal_categories', 'client_tags'
));
