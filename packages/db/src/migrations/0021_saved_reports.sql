-- Saved reports (R7/R8/M25). What's saved is the question — the subject,
-- the columns, the filters — never the answer: a report run tomorrow is
-- tomorrow's numbers, over whoever runs it is allowed to see. Retired,
-- never deleted, like everything else here.

CREATE TABLE "saved_reports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" text NOT NULL CHECK (length(btrim("name")) BETWEEN 1 AND 120),
  "description" text CHECK ("description" IS NULL OR length("description") <= 500),
  -- The report request as the API accepts it, checked again every time it
  -- runs: a column dropped from the catalog makes it refuse with a reason
  -- rather than quietly report something different.
  "definition" jsonb NOT NULL,
  "owner_id" uuid NOT NULL REFERENCES "users"("id"),
  -- Shared: everyone who builds reports sees it and can run it; only the
  -- owner changes it.
  "shared" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  "retired_at" timestamptz,
  "retired_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "saved_reports_retired_by" CHECK (("retired_at" IS NULL) = ("retired_by_id" IS NULL))
);
CREATE INDEX "saved_reports_owner" ON "saved_reports" ("owner_id") WHERE "retired_at" IS NULL;
