-- Client IDs (Cameron, 2026-12-09): every client gets a number the
-- system assigns when the record is made, shown as NMBM-0001, NMBM-0002
-- and so on, and never changed or reused. And an "External ID" staff
-- type in: another agency's or funder's number for the same person.
--
-- The number comes from a sequence, so two records made at the same
-- moment can't draw the same one, and the unique index below refuses it
-- if anything ever tried. A number drawn by a transaction that rolls
-- back is skipped rather than handed out again: a gap is harmless, a
-- reused number would point at two people.
--
-- Production has live clients, so they're numbered here in the order
-- their records were made (ties by id, which is only to make the order
-- total), starting at 1. ADD COLUMN takes the table's lock until this
-- migration commits, so the previous release can't add a client between
-- the backfill and the default being set; any it adds after commit get
-- the default like everyone else.
CREATE SEQUENCE IF NOT EXISTS "participants_client_number_seq" AS bigint START WITH 1;

ALTER TABLE "participants" ADD COLUMN "client_number" bigint;

UPDATE "participants" p
SET "client_number" = o.n
FROM (
  SELECT "id", row_number() OVER (ORDER BY "created_at", "id") AS n
  FROM "participants"
) o
WHERE p."id" = o."id";

-- The next record gets the number after the last one given. `false`
-- means "this value hasn't been used yet", which is what makes an empty
-- table start at 1.
SELECT setval(
  '"participants_client_number_seq"',
  COALESCE((SELECT max("client_number") FROM "participants"), 0) + 1,
  false
);

ALTER TABLE "participants"
  ALTER COLUMN "client_number" SET DEFAULT nextval('"participants_client_number_seq"'),
  ALTER COLUMN "client_number" SET NOT NULL;

ALTER SEQUENCE "participants_client_number_seq" OWNED BY "participants"."client_number";

CREATE UNIQUE INDEX "participants_client_number" ON "participants" ("client_number");

-- Permanent: nothing in the app writes the number after the record is
-- made, and the database refuses it if anything tries, so an ID on a
-- printed form or another agency's file always leads back to the same
-- person.
CREATE FUNCTION "participants_client_number_fixed"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."client_number" IS DISTINCT FROM OLD."client_number" THEN
    RAISE EXCEPTION 'A client ID never changes' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "participants_client_number_fixed"
  BEFORE UPDATE OF "client_number" ON "participants"
  FOR EACH ROW EXECUTE FUNCTION "participants_client_number_fixed"();

-- The ID as people read it, written by the database from the number so
-- the two can never disagree. Four digits at least; NMBM-10000 after
-- NMBM-9999, never cut short (lpad alone truncates a longer value).
ALTER TABLE "participants" ADD COLUMN "client_id" text
  GENERATED ALWAYS AS (
    'NMBM-' || lpad("client_number"::text, greatest(4, length("client_number"::text)), '0')
  ) STORED;

-- Typed by staff, so optional and not unique: two agencies can use the
-- same number, and a record with none is normal.
ALTER TABLE "participants" ADD COLUMN "external_id" text;

-- Search finds a client by the start of their external ID, ignoring case.
CREATE INDEX "participants_external_id_lower" ON "participants" (lower("external_id") text_pattern_ops);
