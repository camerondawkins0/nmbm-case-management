-- A second, optional case manager on a client: somebody who works the
-- case alongside its case manager, sees it on their own caseload and can
-- write to it.
--
-- A table of its own rather than a role column on "assignments": every
-- reader of that table (the caseload list, the review queues, the
-- former-worker window, the record export, the report builder) means
-- "the case manager" by it and expects at most one open row per client.
-- A second kind of row there would double clients on lists and could hand
-- the closed-record window to whoever was added last. Kept apart, those
-- readers stay right without being touched, and this deploy's old code
-- never sees a secondary at all.
--
-- Same shape as "assignments", for the same reason: ended, never deleted,
-- so who helped on a case in March is still answerable in October.
CREATE TABLE "secondary_assignments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "worker_id" uuid NOT NULL REFERENCES "users"("id"),
  "assigned_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "started_at" timestamptz NOT NULL DEFAULT now(),
  "ended_at" timestamptz,
  "ended_by_id" uuid REFERENCES "users"("id")
);

-- One secondary at a time, held by the database so two supervisors
-- choosing at once can't both win.
CREATE UNIQUE INDEX "secondary_assignments_one_open"
  ON "secondary_assignments" ("participant_id") WHERE "ended_at" IS NULL;

-- Caseload lookups go by worker.
CREATE INDEX "secondary_assignments_open_by_worker"
  ON "secondary_assignments" ("worker_id") WHERE "ended_at" IS NULL;
