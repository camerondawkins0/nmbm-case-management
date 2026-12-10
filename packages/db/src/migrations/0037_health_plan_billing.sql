-- Health plan billing: CalAIM Enhanced Care Management (ECM), brought
-- over from the WSL system's ecm-billing module (Cameron, 2026-12-10).
-- NMBM bill the health plan for ECM visits, and the plan reports them to
-- DHCS. Contracts, enrollments, the billing detail of a contact note, the
-- DHCS code set, and invoices in DHCS's invoice layout.
--
-- What differs from WSL, on purpose: the encounter hangs off a contact
-- note (NMBM have no services table in use), and its day, client and
-- rendering staff member are the note's, read through it; which contract
-- covers it is worked out from the enrollments and that day rather than
-- stored; the staff type is the note's clinical-staff mark (migration
-- 0031); diagnosis codes are an array on the row, so correcting them
-- deletes nothing; and the invoice file is kept in its row.
--
-- Additive only: new types and tables, and nullable or defaulted columns
-- on funding_sources (unused until now) and users. The release before
-- this one runs against it during a deploy and never reads any of it.

CREATE TYPE "ecm_staff_type" AS ENUM ('clinical', 'non_clinical');
CREATE TYPE "ecm_modality" AS ENUM ('in_person', 'telehealth');
CREATE TYPE "ecm_event_type" AS ENUM ('core_service', 'outreach', 'team_conference');
CREATE TYPE "ecm_outreach_outcome" AS ENUM ('successful', 'unsuccessful');
CREATE TYPE "ecm_invoice_status" AS ENUM ('submitted', 'paid', 'rejected', 'voided');

-- NMBM as a billing entity. One row: two would make which NPI an invoice
-- went out under depend on query order.
CREATE TABLE "billing_profile" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "legal_name" text NOT NULL,
  "npi" text NOT NULL CHECK ("npi" ~ '^\d{10}$'),
  "tin" text NOT NULL,
  "phone" text NOT NULL,
  "address" text NOT NULL,
  "city" text NOT NULL,
  "state" text NOT NULL,
  "zip" text NOT NULL,
  "updated_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "billing_profile_one_row" ON "billing_profile" ((true));

-- A staff member's own NPI, the invoice's rendering provider.
ALTER TABLE "users" ADD COLUMN "npi" text;
ALTER TABLE "users" ADD CONSTRAINT "users_npi_format" CHECK ("npi" IS NULL OR "npi" ~ '^\d{10}$');

-- A health plan contract NMBM bill under. The table was a placeholder
-- with nothing reading it; existing rows (if any) stay as they are.
ALTER TABLE "funding_sources"
  ADD COLUMN "invoice_payer_name" text,
  ADD COLUMN "invoice_payer_id" text,
  ADD COLUMN "unit_rate" numeric(12, 2) CHECK ("unit_rate" IS NULL OR "unit_rate" >= 0),
  ADD COLUMN "active" boolean NOT NULL DEFAULT true,
  ADD COLUMN "created_by_id" uuid REFERENCES "users"("id"),
  ADD COLUMN "created_at" timestamptz DEFAULT now();

-- DHCS's code set. Seed data rather than code, so a DHCS update is a
-- data change and not a deploy. NULLS NOT DISTINCT matters: a team
-- conference has no staff type or modality, and by default every such
-- row would count as distinct, letting a second one in.
CREATE TABLE "ecm_hcpcs_codes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "hcpcs_code" text NOT NULL,
  "modifier" text,
  "staff_type" "ecm_staff_type",
  "modality" "ecm_modality",
  "event_type" "ecm_event_type" NOT NULL,
  "description" text NOT NULL,
  "dhcs_guidance_version" text NOT NULL,
  "active" boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX "ecm_hcpcs_codes_one_live" ON "ecm_hcpcs_codes" ("event_type", "staff_type", "modality")
  NULLS NOT DISTINCT WHERE "active";

-- The nine combinations, as the WSL system has them from DHCS's January
-- 2026 guidance.
INSERT INTO "ecm_hcpcs_codes" ("hcpcs_code", "modifier", "staff_type", "modality", "event_type", "description", "dhcs_guidance_version") VALUES
  ('G9008', 'U1',    'clinical',     'in_person',  'core_service',    'ECM in person, clinical staff',              '2026-01'),
  ('G9008', 'U1,GQ', 'clinical',     'telehealth', 'core_service',    'ECM telehealth, clinical staff',             '2026-01'),
  ('G9008', 'U8',    'clinical',     'in_person',  'outreach',        'ECM outreach in person, clinical staff',     '2026-01'),
  ('G9008', 'U8,GQ', 'clinical',     'telehealth', 'outreach',        'ECM outreach by phone, clinical staff',      '2026-01'),
  ('G9012', 'U2',    'non_clinical', 'in_person',  'core_service',    'ECM in person, non-clinical staff',          '2026-01'),
  ('G9012', 'U2,GQ', 'non_clinical', 'telehealth', 'core_service',    'ECM telehealth, non-clinical staff',         '2026-01'),
  ('G9012', 'U8',    'non_clinical', 'in_person',  'outreach',        'ECM outreach in person, non-clinical staff', '2026-01'),
  ('G9012', 'U8,GQ', 'non_clinical', 'telehealth', 'outreach',        'ECM outreach by phone, non-clinical staff',  '2026-01'),
  ('G9007', NULL,    NULL,           NULL,         'team_conference', 'ECM multidisciplinary team conference',      '2026-01');

-- Who is authorized for ECM, under which contract, and when.
CREATE TABLE "ecm_enrollments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "contract_id" uuid NOT NULL REFERENCES "funding_sources"("id"),
  "population_of_focus" text,
  "enrollment_date" date NOT NULL,
  "disenrollment_date" date,
  "disenrollment_reason" text,
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "disenrolled_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "ecm_enrollments_dates" CHECK ("disenrollment_date" IS NULL OR "disenrollment_date" >= "enrollment_date"),
  CONSTRAINT "ecm_enrollments_ended" CHECK (
    ("disenrollment_date" IS NULL) = ("disenrollment_reason" IS NULL)
    AND ("disenrollment_date" IS NULL) = ("disenrolled_by_id" IS NULL)
  )
);
-- The service refuses overlapping enrollments under a lock on the client;
-- this is the part the database can hold without an extension.
CREATE UNIQUE INDEX "ecm_enrollments_one_open" ON "ecm_enrollments" ("participant_id") WHERE "disenrollment_date" IS NULL;
CREATE INDEX "ecm_enrollments_participant" ON "ecm_enrollments" ("participant_id", "enrollment_date");

CREATE TABLE "ecm_invoices" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "contract_id" uuid NOT NULL REFERENCES "funding_sources"("id"),
  "period_start" date NOT NULL,
  "period_end" date NOT NULL,
  "invoice_number" text NOT NULL UNIQUE CHECK ("invoice_number" ~ '^\d{10}$'),
  "invoice_date" date NOT NULL,
  "status" "ecm_invoice_status" NOT NULL DEFAULT 'submitted',
  "total_amount" numeric(12, 2) NOT NULL CHECK ("total_amount" >= 0),
  "encounter_count" smallint NOT NULL CHECK ("encounter_count" > 0),
  "file_csv" text NOT NULL,
  "generated_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "generated_at" timestamptz NOT NULL DEFAULT now(),
  "status_changed_by_id" uuid REFERENCES "users"("id"),
  "status_changed_at" timestamptz,
  CONSTRAINT "ecm_invoices_period" CHECK ("period_end" >= "period_start")
);
CREATE INDEX "ecm_invoices_contract" ON "ecm_invoices" ("contract_id", "period_start" DESC);

CREATE TABLE "ecm_encounters" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "note_id" uuid NOT NULL REFERENCES "notes"("id"),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "event_type" "ecm_event_type" NOT NULL,
  "modality" "ecm_modality" NOT NULL,
  "outreach_outcome" "ecm_outreach_outcome",
  "hcpcs_code_id" uuid NOT NULL REFERENCES "ecm_hcpcs_codes"("id"),
  "place_of_service" text NOT NULL CHECK ("place_of_service" ~ '^\d{2}$'),
  "homelessness_indicator" boolean NOT NULL DEFAULT false,
  "unit_count" numeric(8, 2) NOT NULL CHECK ("unit_count" > 0),
  "unit_cost" numeric(12, 2) NOT NULL CHECK ("unit_cost" >= 0),
  "charge_amount" numeric(12, 2) NOT NULL,
  "diagnosis_codes" text[] NOT NULL DEFAULT '{}'::text[] CHECK (cardinality("diagnosis_codes") <= 10),
  "invoice_id" uuid REFERENCES "ecm_invoices"("id"),
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_by_id" uuid REFERENCES "users"("id"),
  "updated_at" timestamptz,
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  -- Stored because DHCS asks for it, and held to its own arithmetic so it
  -- can't drift from its parts.
  CONSTRAINT "ecm_encounters_charge" CHECK ("charge_amount" = round("unit_count" * "unit_cost", 2)),
  CONSTRAINT "ecm_encounters_outreach" CHECK (("event_type" = 'outreach') = ("outreach_outcome" IS NOT NULL)),
  CONSTRAINT "ecm_encounters_voided" CHECK (
    ("voided_at" IS NULL) = ("voided_by_id" IS NULL) AND ("voided_at" IS NULL) = ("void_reason" IS NULL)
  )
);
-- One live encounter per note; a voided one can be followed by its
-- correction.
CREATE UNIQUE INDEX "ecm_encounters_one_per_note" ON "ecm_encounters" ("note_id") WHERE "voided_at" IS NULL;
CREATE INDEX "ecm_encounters_participant" ON "ecm_encounters" ("participant_id");
CREATE INDEX "ecm_encounters_invoice" ON "ecm_encounters" ("invoice_id");
CREATE INDEX "ecm_encounters_uninvoiced" ON "ecm_encounters" ("participant_id") WHERE "invoice_id" IS NULL AND "voided_at" IS NULL;

-- An encounter is about its note's client, always. The service sets it
-- from the note; this refuses anything else that tries otherwise.
CREATE FUNCTION "ecm_encounters_same_client"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "notes" n WHERE n."id" = NEW."note_id" AND n."participant_id" = NEW."participant_id") THEN
    RAISE EXCEPTION 'An encounter is about its note''s client' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ecm_encounters_same_client" BEFORE INSERT OR UPDATE OF "note_id", "participant_id" ON "ecm_encounters"
  FOR EACH ROW EXECUTE FUNCTION "ecm_encounters_same_client"();
