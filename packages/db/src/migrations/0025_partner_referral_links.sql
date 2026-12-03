-- Referrals sent in by partner agencies themselves, through a link NMBM
-- give them. The partner isn't signed in: the link's secret is the only
-- thing that lets a submission in, so only a hash of it is stored, and a
-- lost link means a new one. Nothing is deleted: a link that should stop
-- working is revoked, with who and when.
CREATE TABLE "partner_referral_links" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "partner_name" text NOT NULL,
  -- What a referral through this link counts as in the queue and the
  -- reports, the same choice intake makes when they type one in.
  "source_type" "incoming_referral_source" NOT NULL,
  -- Who at the partner hears what happened, for closing the loop.
  "partner_contact" text,
  "token_hash" text NOT NULL UNIQUE,
  -- The last day it works, in Long Beach. None: until revoked.
  "expires_on" date,
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "revoked_at" timestamptz,
  "revoked_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "partner_referral_links_revoked_by_someone"
    CHECK (("revoked_at" IS NULL) = ("revoked_by_id" IS NULL))
);

-- A referral that came through a link has nobody at NMBM who recorded
-- it. Naming the person who made the link would say they typed it in.
-- Dropping NOT NULL is safe while the old version still runs: it always
-- names somebody.
ALTER TABLE "incoming_referrals" ALTER COLUMN "recorded_by_id" DROP NOT NULL;
ALTER TABLE "incoming_referrals"
  ADD COLUMN "partner_link_id" uuid REFERENCES "partner_referral_links"("id"),
  ADD COLUMN "address_line1" text,
  ADD COLUMN "address_line2" text,
  ADD COLUMN "city" text,
  ADD COLUMN "state" text,
  ADD COLUMN "postal_code" text,
  -- A plan the payer list doesn't name, as the partner wrote it.
  ADD COLUMN "insurance_provider" text,
  -- What the partner ticked, as the items read when they ticked them
  -- (a referral is a fact about the past; a later rename doesn't change
  -- what was asked for), and anything else they wrote.
  ADD COLUMN "requested_needs" text[],
  ADD COLUMN "additional_needs" text,
  -- The partner confirmed the person agreed to be referred and to the
  -- details being shared. When, because that's the act on record.
  ADD COLUMN "consent_attested_at" timestamptz,
  ADD CONSTRAINT "incoming_referrals_recorded_by_someone"
    CHECK ("recorded_by_id" IS NOT NULL OR "partner_link_id" IS NOT NULL),
  -- Nothing comes through a partner link without that confirmation.
  ADD CONSTRAINT "incoming_referrals_partner_consent"
    CHECK ("partner_link_id" IS NULL OR "consent_attested_at" IS NOT NULL);

-- The needs a partner can tick are a Settings list.
ALTER TABLE "config_list_items" DROP CONSTRAINT "config_list_items_list_key_check";
ALTER TABLE "config_list_items" ADD CONSTRAINT "config_list_items_list_key_check" CHECK ("list_key" IN (
  'note_services', 'referral_services', 'referral_partners', 'consent_forms',
  'housing_agreements', 'housing_referral_sources', 'housing_target_populations', 'housing_exit_outcomes',
  'partner_referral_needs'
));

-- The per-link hourly cap counts a link's recent submissions.
CREATE INDEX "incoming_referrals_partner_link" ON "incoming_referrals" ("partner_link_id", "created_at")
  WHERE "partner_link_id" IS NOT NULL;
