-- Whether a note was written by clinical or non-clinical staff (Cameron,
-- 2026-12-07: anyone may use the clinical forms; the note says which kind
-- of staff wrote it). Fixed when the note is written, from the author's
-- "Clinical staff" permission (notes.clinical_staff), so a later change
-- to their roles doesn't rewrite who wrote what.
--
-- Null on notes written before this, and on any the previous release
-- writes during the deploy: nobody recorded it then, and guessing from
-- the author's roles today could be wrong.
ALTER TABLE "notes" ADD COLUMN "author_clinical" boolean;
