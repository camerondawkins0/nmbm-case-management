-- A prior authorization number on the client's record (Cameron,
-- 2026-12-10): the plan's number, typed by staff, optional. Who may see
-- it, and the External ID beside it, is two new permissions in the
-- reference seed, not anything here.
--
-- Additive only: one nullable column. The release before this one runs
-- against it during a deploy and never reads it.
ALTER TABLE "participants" ADD COLUMN "prior_authorization_number" text;
ALTER TABLE "participants" ADD CONSTRAINT "participants_prior_authorization_number_length"
  CHECK ("prior_authorization_number" IS NULL OR length("prior_authorization_number") <= 100);
