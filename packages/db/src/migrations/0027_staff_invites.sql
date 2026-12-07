-- Staff added on the Staff page before they have ever signed in, with
-- the roles they should have, so their first Google sign-in lands them
-- in a working account instead of the no-role holding page.
--
-- A separate table, not a users row made early: a users row counts
-- toward the lockout guard and offers itself for caseloads, and an
-- invite with a mistyped address must never do either. The users row is
-- still made by the first sign-in, as it always has been.
--
-- Nothing is deleted: an invite that shouldn't be used is withdrawn,
-- with who and when, and one that has been used records the account it
-- became.
CREATE TABLE "staff_invites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Stored lower-case and trimmed, and compared that way at sign-in:
  -- Google's address and what an administrator typed may differ in case.
  "email" text NOT NULL,
  -- For the Staff page until they sign in; Google's name wins after.
  "display_name" text,
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_by_id" uuid REFERENCES "users"("id"),
  "updated_at" timestamptz,
  "accepted_at" timestamptz,
  "accepted_user_id" uuid REFERENCES "users"("id"),
  "withdrawn_at" timestamptz,
  "withdrawn_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "staff_invites_email_normalized" CHECK ("email" = lower(btrim("email")) AND "email" <> ''),
  CONSTRAINT "staff_invites_accepted_by_someone"
    CHECK (("accepted_at" IS NULL) = ("accepted_user_id" IS NULL)),
  CONSTRAINT "staff_invites_withdrawn_by_someone"
    CHECK (("withdrawn_at" IS NULL) = ("withdrawn_by_id" IS NULL)),
  CONSTRAINT "staff_invites_used_or_withdrawn"
    CHECK ("accepted_at" IS NULL OR "withdrawn_at" IS NULL)
);

-- One open invite per address, so a first sign-in never has to choose
-- between two sets of roles. A withdrawn or used one doesn't block
-- inviting the address again.
CREATE UNIQUE INDEX "staff_invites_one_open_per_email"
  ON "staff_invites" ("email")
  WHERE "accepted_at" IS NULL AND "withdrawn_at" IS NULL;

CREATE TABLE "staff_invite_roles" (
  "invite_id" uuid NOT NULL REFERENCES "staff_invites"("id"),
  "role_id" uuid NOT NULL REFERENCES "roles"("id"),
  PRIMARY KEY ("invite_id", "role_id")
);

-- Sign-in now matches an existing account without regard to case, the
-- same way invites are matched. This makes that lookup an index scan.
CREATE INDEX "users_email_lower" ON "users" (lower("email"));
