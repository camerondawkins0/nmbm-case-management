-- Extra permissions for one person, on top of what their roles give
-- (Cameron, 2026-12-15): somebody takes on a duty their role doesn't
-- cover, and giving it to the whole role would give it to everyone
-- else who holds it.
--
-- Grant-only. A row adds a permission; nothing here takes one away,
-- because a role that says one thing and a person who quietly doesn't
-- follow it is the kind of access nobody can read off a screen.
--
-- Numbered 0041 with a journal "when" after 0040 (the note template
-- builder, PR 43), which is open at the same time: Drizzle skips a
-- migration older than the last one applied, so 0040 merges first.
--
-- Additive only: one new table. The release before this one runs
-- against it during a deploy and never reads it, so for those minutes
-- an extra simply doesn't apply yet.
--
-- Nothing is deleted. Removing an extra stamps who, when and why, and
-- the row stays as the record of who could do what, and when.
--
-- Whether an extra applies today is worked out from expires_on (the
-- last day it applies, in NMBM's own day) at every request, never
-- stored: an expired extra simply stops counting.
CREATE TABLE "user_permission_grants" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" uuid NOT NULL REFERENCES "users"("id"),
  "permission_id" uuid NOT NULL REFERENCES "permissions"("id"),
  "reason" text NOT NULL,
  "expires_on" date,
  "granted_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "granted_at" timestamptz NOT NULL DEFAULT now(),
  "revoked_at" timestamptz,
  "revoked_by_id" uuid REFERENCES "users"("id"),
  "revoke_reason" text,
  CONSTRAINT "user_permission_grants_reason" CHECK (length(btrim("reason")) > 0),
  CONSTRAINT "user_permission_grants_revoked" CHECK (("revoked_at" IS NULL) = ("revoked_by_id" IS NULL)),
  CONSTRAINT "user_permission_grants_revoke_reason" CHECK ("revoked_at" IS NOT NULL OR "revoke_reason" IS NULL)
);
-- One standing grant of a permission per person. Giving it again (a new
-- end date, a new reason) closes the old row in the same transaction.
CREATE UNIQUE INDEX "user_permission_grants_one_standing" ON "user_permission_grants" ("user_id", "permission_id")
  WHERE "revoked_at" IS NULL;
CREATE INDEX "user_permission_grants_permission" ON "user_permission_grants" ("permission_id") WHERE "revoked_at" IS NULL;
