-- The kiosk (M13): a participant fills in a form on a tablet, at NMBM,
-- with the worker who started it nearby. The worker starts it from the
-- record and gets a short code; the tablet sits on /kiosk and takes it.
-- The form is an ordinary 'self' assessment — the participant's own
-- words, under the same rules as one filled in from a link — and a
-- kiosk session is one way into it.
--
-- Only hashes are kept: of the code, and of the cookie the tablet holds
-- once the code is in. Whether a session is waiting, in use, timed out
-- or its code expired is read from the timestamps, never stored.
CREATE TABLE "assessment_kiosk_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "assessment_id" uuid NOT NULL REFERENCES "assessments"("id"),
  "code_hash" text NOT NULL,
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "code_expires_at" timestamptz NOT NULL,
  -- When the code was typed in. A code works once.
  "started_at" timestamptz,
  "access_hash" text,
  "access_expires_at" timestamptz,
  -- Ended on purpose: replaced by a new code, ended by the worker
  -- (ended_by_id), or by the participant from the tablet (no one to
  -- name). Running out of time is not an end; it's read from the clock.
  "ended_at" timestamptz,
  "ended_by_id" uuid REFERENCES "users"("id"),
  "submitted_at" timestamptz,
  CONSTRAINT "kiosk_access_after_start" CHECK ("access_hash" IS NULL OR "started_at" IS NOT NULL),
  CONSTRAINT "kiosk_one_ending" CHECK ("ended_at" IS NULL OR "submitted_at" IS NULL)
);

-- One open session per form: a new code ends the last one in the same
-- transaction, so a code read out earlier can't still work beside it.
CREATE UNIQUE INDEX "assessment_kiosk_sessions_one_open"
  ON "assessment_kiosk_sessions" ("assessment_id")
  WHERE "ended_at" IS NULL AND "submitted_at" IS NULL;

-- A code not yet used names one session. Issuing draws again on a clash.
CREATE UNIQUE INDEX "assessment_kiosk_sessions_unused_code"
  ON "assessment_kiosk_sessions" ("code_hash")
  WHERE "started_at" IS NULL AND "ended_at" IS NULL AND "submitted_at" IS NULL;

CREATE UNIQUE INDEX "assessment_kiosk_sessions_access"
  ON "assessment_kiosk_sessions" ("access_hash")
  WHERE "access_hash" IS NOT NULL;

-- Wrong codes, for holding back guessing. Kept apart from the audit log
-- because a wrong code names no record; the address is all there is.
CREATE TABLE "kiosk_code_misses" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "address" text NOT NULL,
  "at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX "kiosk_code_misses_at" ON "kiosk_code_misses" ("at");
