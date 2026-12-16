-- Community Supports billing (Cameron, 2026-12-15). NMBM already record
-- housing Community Supports authorizations (0019), the work done under
-- them and the deposits paid; 0038 added DHCS's Community Supports codes
-- as reference data. This bills that work to a health plan contract, on
-- the same invoices as ECM (0037), in DHCS's invoice layout.
--
-- What's derived rather than stored (CLAUDE.md rule 9): a billed line's
-- day, client and rendering staff member are its housing service's (or
-- its paid deposit's), read through it; which contract it bills under is
-- its authorization's, read at invoice time.
--
-- Additive only: a nullable column on cs_authorizations, a defaulted one
-- on ecm_invoices, two new tables. The release before this one runs
-- against it during a deploy and never reads any of it; every existing
-- invoice is ECM, which is what the default says.

-- The contract an authorization's work is billed under. Optional: an
-- authorization is recorded long before anyone bills it, and billing
-- refuses to invoice what isn't under a contract.
ALTER TABLE "cs_authorizations" ADD COLUMN "contract_id" uuid REFERENCES "funding_sources"("id");

-- Which program an invoice is for. One contract can carry both, and a plan
-- takes ECM and Community Supports invoices separately.
ALTER TABLE "ecm_invoices" ADD COLUMN "program" "hcpcs_program" NOT NULL DEFAULT 'ecm';

-- A contract's rate for a Community Supports code. ECM has one rate per
-- contract; Community Supports pay differently by service and unit (a
-- day of navigation is not fifteen minutes of tenancy support). A new
-- rate retires the old one: nothing is deleted.
CREATE TABLE "cs_rates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "contract_id" uuid NOT NULL REFERENCES "funding_sources"("id"),
  "hcpcs_code_id" uuid NOT NULL REFERENCES "ecm_hcpcs_codes"("id"),
  "rate" numeric(12, 2) NOT NULL CHECK ("rate" >= 0),
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "retired_at" timestamptz,
  "retired_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "cs_rates_retired" CHECK (("retired_at" IS NULL) = ("retired_by_id" IS NULL))
);
CREATE UNIQUE INDEX "cs_rates_one_live" ON "cs_rates" ("contract_id", "hcpcs_code_id") WHERE "retired_at" IS NULL;

-- The billing of one piece of Community Supports work: a logged housing
-- service, or a paid deposit. Exactly one of the two.
CREATE TABLE "cs_billing_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "authorization_id" uuid NOT NULL REFERENCES "cs_authorizations"("id"),
  "housing_service_id" uuid REFERENCES "housing_services"("id"),
  "deposit_id" uuid REFERENCES "housing_deposits"("id"),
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
  CONSTRAINT "cs_billing_lines_one_source" CHECK (num_nonnulls("housing_service_id", "deposit_id") = 1),
  CONSTRAINT "cs_billing_lines_charge" CHECK ("charge_amount" = round("unit_count" * "unit_cost", 2)),
  CONSTRAINT "cs_billing_lines_voided" CHECK (
    ("voided_at" IS NULL) = ("voided_by_id" IS NULL) AND ("voided_at" IS NULL) = ("void_reason" IS NULL)
  )
);
-- One live line per piece of work; a voided one can be followed by its
-- correction.
CREATE UNIQUE INDEX "cs_billing_lines_one_per_service" ON "cs_billing_lines" ("housing_service_id")
  WHERE "voided_at" IS NULL AND "housing_service_id" IS NOT NULL;
CREATE UNIQUE INDEX "cs_billing_lines_one_per_deposit" ON "cs_billing_lines" ("deposit_id")
  WHERE "voided_at" IS NULL AND "deposit_id" IS NOT NULL;
CREATE INDEX "cs_billing_lines_participant" ON "cs_billing_lines" ("participant_id");
CREATE INDEX "cs_billing_lines_invoice" ON "cs_billing_lines" ("invoice_id");

-- A line is about its work's client, under its work's authorization, with
-- a Community Supports code. The service sets all three from the work;
-- this refuses anything else that tries otherwise.
CREATE FUNCTION "cs_billing_lines_consistent"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."housing_service_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "housing_services" s
    WHERE s."id" = NEW."housing_service_id"
      AND s."participant_id" = NEW."participant_id" AND s."authorization_id" = NEW."authorization_id"
  ) THEN
    RAISE EXCEPTION 'A billed line is about its housing service''s client and authorization' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."deposit_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "housing_deposits" d
    WHERE d."id" = NEW."deposit_id"
      AND d."participant_id" = NEW."participant_id" AND d."authorization_id" = NEW."authorization_id"
      AND d."status" = 'paid'
  ) THEN
    RAISE EXCEPTION 'A billed deposit is a paid one, about its own client and authorization' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "ecm_hcpcs_codes" c WHERE c."id" = NEW."hcpcs_code_id" AND c."program" = 'community_supports') THEN
    RAISE EXCEPTION 'Community Supports work bills under a Community Supports code' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "cs_billing_lines_consistent"
  BEFORE INSERT OR UPDATE OF "participant_id", "authorization_id", "housing_service_id", "deposit_id", "hcpcs_code_id"
  ON "cs_billing_lines" FOR EACH ROW EXECUTE FUNCTION "cs_billing_lines_consistent"();

-- A rate is for a Community Supports code.
CREATE FUNCTION "cs_rates_code_is_cs"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "ecm_hcpcs_codes" c WHERE c."id" = NEW."hcpcs_code_id" AND c."program" = 'community_supports') THEN
    RAISE EXCEPTION 'A Community Supports rate is for a Community Supports code' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "cs_rates_code_is_cs" BEFORE INSERT OR UPDATE OF "hcpcs_code_id" ON "cs_rates"
  FOR EACH ROW EXECUTE FUNCTION "cs_rates_code_is_cs"();

-- An invoice's lines are its program's: ECM encounters on an ECM invoice,
-- Community Supports lines on a Community Supports one.
CREATE FUNCTION "cs_billing_lines_invoice_program"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."invoice_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "ecm_invoices" i WHERE i."id" = NEW."invoice_id" AND i."program" = 'community_supports'
  ) THEN
    RAISE EXCEPTION 'Community Supports work goes on a Community Supports invoice' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "cs_billing_lines_invoice_program" BEFORE INSERT OR UPDATE OF "invoice_id" ON "cs_billing_lines"
  FOR EACH ROW EXECUTE FUNCTION "cs_billing_lines_invoice_program"();

CREATE FUNCTION "ecm_encounters_invoice_program"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."invoice_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "ecm_invoices" i WHERE i."id" = NEW."invoice_id" AND i."program" = 'ecm'
  ) THEN
    RAISE EXCEPTION 'ECM encounters go on an ECM invoice' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "ecm_encounters_invoice_program" BEFORE INSERT OR UPDATE OF "invoice_id" ON "ecm_encounters"
  FOR EACH ROW EXECUTE FUNCTION "ecm_encounters_invoice_program"();
