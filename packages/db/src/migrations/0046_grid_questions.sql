-- More kinds of question for the three builders (forms, intake forms,
-- note templates; Cameron, 2026-12-18): a dropdown, a rating scale, a
-- rating scale grid and a checkbox grid.
--
-- A dropdown and a rating scale are one choice drawn differently, so
-- they need nothing but their names. A grid asks several questions
-- that share one set of choices: its questions go in "subquestions",
-- beside "options" (the choices), and its answer is an object keyed by
-- subquestion value.
--
-- Additive only, so the release before this one runs against it
-- unchanged: new enum values it never writes, a new column it never
-- reads, and the note templates' check widened, never narrowed. Enum
-- values are added outside any use of them, which Postgres allows
-- inside the migration's transaction.
ALTER TYPE "question_type" ADD VALUE IF NOT EXISTS 'dropdown';
--> statement-breakpoint
ALTER TYPE "question_type" ADD VALUE IF NOT EXISTS 'rating_scale';
--> statement-breakpoint
ALTER TYPE "question_type" ADD VALUE IF NOT EXISTS 'rating_grid';
--> statement-breakpoint
ALTER TYPE "question_type" ADD VALUE IF NOT EXISTS 'checkbox_grid';
--> statement-breakpoint
ALTER TABLE "assessment_questions" ADD COLUMN "subquestions" jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof("subquestions") = 'array');
--> statement-breakpoint
ALTER TABLE "intake_items" ADD COLUMN "subquestions" jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof("subquestions") = 'array');
--> statement-breakpoint
ALTER TABLE "note_template_items" ADD COLUMN "subquestions" jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof("subquestions") = 'array');
--> statement-breakpoint
-- Note templates keep their kinds in a check rather than the enum
-- (they add "time"), so it's widened here to match.
ALTER TABLE "note_template_items" DROP CONSTRAINT "note_template_items_question_type_check";
--> statement-breakpoint
ALTER TABLE "note_template_items" ADD CONSTRAINT "note_template_items_question_type_check" CHECK ("question_type" IN ('short_text', 'long_text', 'single_choice', 'multi_choice', 'yes_no', 'date', 'number', 'time', 'dropdown', 'rating_scale', 'rating_grid', 'checkbox_grid'));
