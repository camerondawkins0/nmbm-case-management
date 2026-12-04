-- Google accounts outside NMBM's Workspace domain that may sign in
-- anyway, by exact address: someone who looks after the system without
-- being NMBM staff. Sign-in otherwise refuses every account that isn't
-- on the domain. An outside account is capped, in code, to permissions
-- that open no client information (OUTSIDE_ACCOUNT_PERMISSIONS).
--
-- Nothing is deleted: an address that should stop working is revoked,
-- with who and when, and from then on it can't sign in and its open
-- sessions stop working on their next request.
CREATE TABLE "outside_accounts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "email" text NOT NULL,
  -- Who they are and why they're let in.
  "note" text NOT NULL,
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "revoked_at" timestamptz,
  "revoked_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "outside_accounts_email_normalized" CHECK ("email" = lower(btrim("email")) AND "email" <> ''),
  CONSTRAINT "outside_accounts_revoked_by_someone"
    CHECK (("revoked_at" IS NULL) = ("revoked_by_id" IS NULL))
);

CREATE UNIQUE INDEX "outside_accounts_one_open_per_email"
  ON "outside_accounts" ("email")
  WHERE "revoked_at" IS NULL;
