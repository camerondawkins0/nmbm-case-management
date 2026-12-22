-- Notifications (Cameron, 2026-12-21): word inside the app when
-- something needs a person's attention, and an email to chosen
-- addresses when feedback is submitted.
--
-- notifications holds pointers, never text: who it's for, what kind of
-- thing happened, and the id of the thing. The words, a client's name
-- included, are read from the record each time, and only if the person
-- can still see it. So a client handed to someone else takes their name
-- out of the last worker's list with nothing to clean up.
--
-- One row per person, kind and thing. The same thing happening again (a
-- note returned a second time) brings the row back as unread. The history
-- of what happened is the audit log's, not this table's.
--
-- Additive only: two new tables and two empty columns. The release before
-- this one runs against it during a deploy and never reads them.
CREATE TABLE "notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "kind" text NOT NULL,
  "entity_id" uuid NOT NULL,
  "participant_id" uuid REFERENCES "participants"("id"),
  -- Null when nobody signed in did it: a partner's referral.
  "actor_id" uuid REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "read_at" timestamptz,
  CONSTRAINT "notifications_kind" CHECK ("kind" IN (
    'feedback_submitted', 'feedback_updated',
    'note_submitted', 'note_returned',
    'care_plan_submitted', 'care_plan_returned', 'care_plan_approved',
    'client_assigned', 'referral_received'
  ))
);
CREATE UNIQUE INDEX "notifications_one_per_thing" ON "notifications" ("user_id", "kind", "entity_id");
CREATE INDEX "notifications_newest" ON "notifications" ("user_id", "created_at" DESC);

-- Who is emailed when feedback is submitted. Removed, never deleted, so
-- who was being sent reports in a given month stays answerable.
CREATE TABLE "feedback_recipients" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "email" text NOT NULL,
  "added_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "added_at" timestamptz NOT NULL DEFAULT now(),
  "removed_by_id" uuid REFERENCES "users"("id"),
  "removed_at" timestamptz,
  CONSTRAINT "feedback_recipients_lower" CHECK ("email" = lower("email")),
  CONSTRAINT "feedback_recipients_removed" CHECK (("removed_at" IS NULL) = ("removed_by_id" IS NULL))
);
CREATE UNIQUE INDEX "feedback_recipients_one_standing" ON "feedback_recipients" ("email") WHERE "removed_at" IS NULL;

-- Whether the email about a report went out. Both empty: nobody was
-- chosen to receive one, or it was submitted before this existed.
ALTER TABLE "feedback_items" ADD COLUMN "emailed_at" timestamptz;
ALTER TABLE "feedback_items" ADD COLUMN "email_error" text;
