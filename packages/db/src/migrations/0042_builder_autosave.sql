-- Autosave in the three builders: forms, intake forms and note
-- templates (Cameron, 2026-12-15). Each draft version gets a revision
-- number that goes up by one on every save, and who saved it last and
-- when.
--
-- The revision is how two tabs on one draft find out about each other.
-- A save names the revision it was made from; if somebody saved in
-- between, the save is refused rather than quietly throwing away what
-- they did. Without it, autosave turns "two people edited one draft" from
-- a rare event into a routine way to lose work, because nobody presses
-- anything before their changes go out.
--
-- Additive only: three columns on each of three tables, with defaults,
-- so the release before this one runs against it during a deploy
-- without noticing. Saves it makes leave the revision where it is,
-- which only means a tab open across the deploy can't tell that save
-- happened — the same as before this migration.
--
-- Numbered 0042 with a journal "when" after 0041 (per-person extra
-- permissions, PR 44, merged into dev).
ALTER TABLE "assessment_form_versions"
  ADD COLUMN "revision" integer NOT NULL DEFAULT 0,
  ADD COLUMN "saved_at" timestamptz,
  ADD COLUMN "saved_by_id" uuid REFERENCES "users"("id");
ALTER TABLE "intake_form_versions"
  ADD COLUMN "revision" integer NOT NULL DEFAULT 0,
  ADD COLUMN "saved_at" timestamptz,
  ADD COLUMN "saved_by_id" uuid REFERENCES "users"("id");
ALTER TABLE "note_template_versions"
  ADD COLUMN "revision" integer NOT NULL DEFAULT 0,
  ADD COLUMN "saved_at" timestamptz,
  ADD COLUMN "saved_by_id" uuid REFERENCES "users"("id");
