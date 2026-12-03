-- Interim housing: the bed board, ported from the WSL system's Dante's
-- Place. Houses, rooms and beds; outages; stays; the reviews and calls
-- somebody made; month notes. Occupancy and every due date are derived at
-- read time, never stored. The checks hold the rules the app enforces, so
-- a bug or a hand-written query can't leave a row that contradicts itself.
-- Only adds: nothing here changes what the running version reads.
CREATE TYPE "housing_stay_state" AS ENUM ('active', 'on_hold', 'terminated');

CREATE TABLE "housing_sites" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" text NOT NULL CHECK (length(btrim("name")) BETWEEN 1 AND 80),
  "active" boolean NOT NULL DEFAULT true,
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "housing_sites_active_name" ON "housing_sites" (lower("name")) WHERE "active";

CREATE TABLE "housing_rooms" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "site_id" uuid NOT NULL REFERENCES "housing_sites"("id"),
  "name" text NOT NULL CHECK (length(btrim("name")) BETWEEN 1 AND 40),
  -- Null is "no rate set", which isn't the same as free.
  "monthly_rent" numeric(10, 2) CHECK ("monthly_rent" IS NULL OR "monthly_rent" >= 0),
  "sort_order" integer NOT NULL DEFAULT 0,
  "active" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "housing_rooms_site_name" ON "housing_rooms" ("site_id", lower("name"));

CREATE TABLE "housing_beds" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "room_id" uuid NOT NULL REFERENCES "housing_rooms"("id"),
  "label" text NOT NULL CHECK (length(btrim("label")) BETWEEN 1 AND 10),
  "sort_order" integer NOT NULL DEFAULT 0,
  "active" boolean NOT NULL DEFAULT true,
  "created_at" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "housing_beds_room_label" ON "housing_beds" ("room_id", lower("label"));

CREATE TABLE "housing_bed_outages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "bed_id" uuid NOT NULL REFERENCES "housing_beds"("id"),
  "starts_on" date NOT NULL,
  "ends_on" date,
  "reason" text CHECK ("reason" IS NULL OR length("reason") <= 300),
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  CONSTRAINT "housing_bed_outages_range" CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on"),
  CONSTRAINT "housing_bed_outages_void" CHECK (("voided_at" IS NULL) = ("voided_by_id" IS NULL) AND ("voided_at" IS NULL) = ("void_reason" IS NULL))
);
CREATE INDEX "housing_bed_outages_bed" ON "housing_bed_outages" ("bed_id", "starts_on");

CREATE TABLE "housing_stays" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "bed_id" uuid NOT NULL REFERENCES "housing_beds"("id"),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "entry_date" date NOT NULL,
  "exit_date" date,
  "state" "housing_stay_state" NOT NULL DEFAULT 'active',
  "monthly_rent" numeric(10, 2),
  "agreement_id" uuid REFERENCES "config_list_items"("id"),
  "referral_source_id" uuid REFERENCES "config_list_items"("id"),
  "target_population_id" uuid REFERENCES "config_list_items"("id"),
  "enrolled_in_education" boolean,
  "service_plan_completed" boolean,
  "exit_outcome_id" uuid REFERENCES "config_list_items"("id"),
  "vacancy_reason" text CHECK ("vacancy_reason" IS NULL OR length("vacancy_reason") <= 500),
  "notes" text CHECK ("notes" IS NULL OR length("notes") <= 4000),
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz,
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  CONSTRAINT "housing_stays_dates" CHECK ("exit_date" IS NULL OR "exit_date" >= "entry_date"),
  -- A terminated stay ended; left open it would keep the bed taken.
  CONSTRAINT "housing_stays_terminated_has_exit" CHECK ("state" <> 'terminated' OR "exit_date" IS NOT NULL),
  -- Every exit says where they went, and only an exit does.
  CONSTRAINT "housing_stays_outcome_with_exit" CHECK (("exit_outcome_id" IS NULL) = ("exit_date" IS NULL)),
  -- Rent isn't a debt: a negative amount is a slip, not a credit.
  CONSTRAINT "housing_stays_rent_not_negative" CHECK ("monthly_rent" IS NULL OR "monthly_rent" >= 0),
  CONSTRAINT "housing_stays_void" CHECK (("voided_at" IS NULL) = ("voided_by_id" IS NULL) AND ("voided_at" IS NULL) = ("void_reason" IS NULL))
);
CREATE INDEX "housing_stays_bed" ON "housing_stays" ("bed_id", "entry_date");
CREATE INDEX "housing_stays_participant" ON "housing_stays" ("participant_id", "entry_date");
-- One open stay a bed, and one a person: two people can't sleep in one
-- bed, and one person can't be in two. The app also refuses a backdated
-- stay that overlaps a closed one, which an index can't see.
CREATE UNIQUE INDEX "housing_stays_one_open_per_bed" ON "housing_stays" ("bed_id") WHERE "exit_date" IS NULL AND "voided_at" IS NULL;
CREATE UNIQUE INDEX "housing_stays_one_open_per_person" ON "housing_stays" ("participant_id") WHERE "exit_date" IS NULL AND "voided_at" IS NULL;

CREATE TABLE "housing_stay_reviews" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "stay_id" uuid NOT NULL REFERENCES "housing_stays"("id"),
  "day_offset" integer NOT NULL CHECK ("day_offset" IN (90, 180)),
  "completed_on" date NOT NULL,
  "note" text NOT NULL CHECK (length(btrim("note")) BETWEEN 1 AND 8000),
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  CONSTRAINT "housing_stay_reviews_void" CHECK (("voided_at" IS NULL) = ("voided_by_id" IS NULL) AND ("voided_at" IS NULL) = ("void_reason" IS NULL))
);
CREATE UNIQUE INDEX "housing_stay_reviews_once" ON "housing_stay_reviews" ("stay_id", "day_offset") WHERE "voided_at" IS NULL;

CREATE TABLE "housing_stay_follow_ups" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "stay_id" uuid NOT NULL REFERENCES "housing_stays"("id"),
  "day_offset" integer NOT NULL CHECK ("day_offset" IN (30, 60, 90)),
  "completed_on" date NOT NULL,
  "still_housed" boolean NOT NULL,
  "note" text CHECK ("note" IS NULL OR length("note") <= 2000),
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  CONSTRAINT "housing_stay_follow_ups_void" CHECK (("voided_at" IS NULL) = ("voided_by_id" IS NULL) AND ("voided_at" IS NULL) = ("void_reason" IS NULL))
);
CREATE UNIQUE INDEX "housing_stay_follow_ups_once" ON "housing_stay_follow_ups" ("stay_id", "day_offset") WHERE "voided_at" IS NULL;

CREATE TABLE "housing_month_notes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "site_id" uuid NOT NULL REFERENCES "housing_sites"("id"),
  "month" date NOT NULL CHECK (extract(day FROM "month") = 1),
  "narrative" text CHECK ("narrative" IS NULL OR length("narrative") <= 8000),
  "total_beds_override" integer CHECK ("total_beds_override" IS NULL OR "total_beds_override" >= 0),
  "updated_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "housing_month_notes_site_month" ON "housing_month_notes" ("site_id", "month");

-- The placement dropdowns and exit outcomes are Settings lists. An exit
-- outcome says what it counts as; nothing else does.
ALTER TABLE "config_list_items" DROP CONSTRAINT "config_list_items_list_key_check";
ALTER TABLE "config_list_items" ADD CONSTRAINT "config_list_items_list_key_check" CHECK ("list_key" IN (
  'note_services', 'referral_services', 'referral_partners', 'consent_forms',
  'housing_agreements', 'housing_referral_sources', 'housing_target_populations', 'housing_exit_outcomes'
));
ALTER TABLE "config_list_items" ADD COLUMN "exit_counts" text[];
ALTER TABLE "config_list_items" ADD CONSTRAINT "config_list_items_exit_counts_on_outcomes" CHECK (
  ("list_key" = 'housing_exit_outcomes') = ("exit_counts" IS NOT NULL)
  AND ("exit_counts" IS NULL OR "exit_counts" <@ ARRAY['positive_housing', 'employment', 'institution', 'family_reunification']::text[])
);
