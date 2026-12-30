-- Housing work written as a note (NMBM, through Cameron, 2026-12-30). A
-- note for a service marked as housing work says how long it took and how
-- it was done, and goes on the housing log under an approved authorization
-- that covers its day. Until there is one it waits, which is worked out
-- from the authorizations rather than stored.

-- Work done without the client, such as a call to a landlord: neither
-- reached nor missed, so the missed-contact run (v_no_contact_counts)
-- passes over it as it stands. The checks below compare as text because a
-- new value can't be used as itself in the transaction that adds it.
ALTER TYPE "contact_result" ADD VALUE IF NOT EXISTS 'on_behalf';

-- Which note services count as housing work, under which of the two
-- Community Supports logged as time, and as which activity.
ALTER TABLE "config_list_items"
  ADD COLUMN "housing_services" text[],
  ADD COLUMN "housing_activity" "housing_activity",
  ADD CONSTRAINT "config_list_items_housing_work" CHECK (
    ("housing_services" IS NULL) = ("housing_activity" IS NULL)
    AND ("housing_services" IS NULL OR (
      "list_key" = 'note_services'
      AND cardinality("housing_services") > 0
      AND "housing_services" <@ ARRAY['housing_transition_navigation', 'housing_tenancy_sustaining']
    ))
  );

ALTER TABLE "notes"
  ADD COLUMN "work_minutes" integer CHECK ("work_minutes" BETWEEN 1 AND 720),
  ADD COLUMN "work_method" "service_contact_method",
  ADD COLUMN "housing_off_at" timestamptz,
  ADD COLUMN "housing_off_by_id" uuid REFERENCES "users"("id"),
  ADD COLUMN "housing_off_reason" text,
  ADD CONSTRAINT "notes_work" CHECK (
    ("work_minutes" IS NULL) = ("work_method" IS NULL)
    AND ("work_minutes" IS NULL OR "contact_result"::text <> 'no_contact')
    -- On their behalf is said twice, as the outcome and the method, and
    -- the two agree. Never without the work it describes.
    AND ("contact_result"::text = 'on_behalf') = ("work_method" IS NOT NULL AND "work_method" = 'collateral')
  ),
  ADD CONSTRAINT "notes_housing_off" CHECK (
    ("housing_off_at" IS NULL) = ("housing_off_by_id" IS NULL) AND ("housing_off_at" IS NULL) = ("housing_off_reason" IS NULL)
  );
CREATE INDEX "notes_housing_work" ON "notes" ("episode_id", "service_date") WHERE "work_minutes" IS NOT NULL;

ALTER TABLE "note_revisions"
  ADD COLUMN "work_minutes" integer,
  ADD COLUMN "work_method" "service_contact_method";

-- An entry on the housing log is a note, whose text says what was done, or
-- was logged before this with text of its own.
ALTER TABLE "housing_services"
  ADD COLUMN "note_id" uuid REFERENCES "notes"("id"),
  ALTER COLUMN "note" DROP NOT NULL,
  ADD CONSTRAINT "housing_services_one_text" CHECK (num_nonnulls("note_id", "note") = 1);
-- On the log once at a time.
CREATE UNIQUE INDEX "housing_services_one_per_note" ON "housing_services" ("note_id") WHERE "voided_at" IS NULL AND "note_id" IS NOT NULL;

-- A live entry says what its note says: client, stay, author, day, minutes
-- and method. The service keeps them in step in one transaction, so this
-- is checked as that commits.
CREATE FUNCTION "housing_service_matches_note"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  nid uuid;
BEGIN
  IF TG_TABLE_NAME = 'notes' THEN nid := NEW."id"; ELSE nid := NEW."note_id"; END IF;
  IF EXISTS (
    SELECT 1 FROM "housing_services" s JOIN "notes" n ON n."id" = s."note_id"
    WHERE s."note_id" = nid AND s."voided_at" IS NULL
      AND (s."participant_id", s."episode_id", s."author_id", s."service_date", s."minutes", s."contact_method")
        IS DISTINCT FROM (n."participant_id", n."episode_id", n."author_id", n."service_date", n."work_minutes", n."work_method")
  ) THEN
    RAISE EXCEPTION 'A housing log entry says what its note says' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "housing_service_matches_note" AFTER INSERT OR UPDATE ON "housing_services"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."note_id" IS NOT NULL) EXECUTE FUNCTION "housing_service_matches_note"();
CREATE CONSTRAINT TRIGGER "note_matches_housing_service" AFTER UPDATE ON "notes"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "housing_service_matches_note"();
