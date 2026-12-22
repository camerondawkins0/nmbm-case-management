-- Appointments, transportation and financial assistance (NMBM's staff,
-- through the feedback page, December 2026): three logs on the client's
-- record. Each row belongs to the stay it was recorded in and is voided,
-- never deleted.
--
-- Whether an appointment or ride is still to come is worked out from its
-- day; only what somebody said happened (the outcome) is stored.
--
-- Additive only: new enums and tables. The release before this one never
-- reads them. Numbered 0047 with a journal "when" after 0046 (grid
-- questions, PR 54, in production).
CREATE TYPE "appointment_kind" AS ENUM ('medical', 'dental', 'behavioral_health', 'housing', 'benefits', 'legal', 'employment', 'education', 'id_documents', 'other');
CREATE TYPE "appointment_outcome" AS ENUM ('kept', 'missed', 'canceled');
CREATE TYPE "ride_kind" AS ENUM ('shared_ride', 'nmbm_vehicle', 'medical_transport', 'public_transit', 'taxi', 'other');
CREATE TYPE "ride_outcome" AS ENUM ('completed', 'no_show', 'canceled');
CREATE TYPE "financial_assistance_kind" AS ENUM ('rent', 'deposit', 'utilities', 'food', 'clothing', 'household', 'transportation', 'phone', 'medical', 'id_documents', 'child_care', 'other');
CREATE TYPE "payment_method" AS ENUM ('check', 'card', 'cash', 'gift_card', 'bank_transfer', 'voucher', 'other');

CREATE TABLE "appointments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "episode_id" uuid NOT NULL REFERENCES "episodes"("id"),
  "kind" "appointment_kind" NOT NULL,
  "appointment_date" date NOT NULL,
  "start_time" text CHECK ("start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  "with_whom" text NOT NULL,
  "location" text,
  "note" text,
  "outcome" "appointment_outcome",
  "outcome_by_id" uuid REFERENCES "users"("id"),
  "outcome_at" timestamptz,
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  CONSTRAINT "appointment_outcome_recorded" CHECK (("outcome" IS NULL) = ("outcome_by_id" IS NULL) AND ("outcome" IS NULL) = ("outcome_at" IS NULL)),
  CONSTRAINT "appointment_void" CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL) AND ("voided_at" IS NULL) = ("voided_by_id" IS NULL))
);
CREATE INDEX "appointments_participant_idx" ON "appointments" ("participant_id", "appointment_date");

CREATE TABLE "rides" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "episode_id" uuid NOT NULL REFERENCES "episodes"("id"),
  "appointment_id" uuid REFERENCES "appointments"("id"),
  "kind" "ride_kind" NOT NULL,
  "ride_date" date NOT NULL,
  "pickup_time" text CHECK ("pickup_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  "from_address" text NOT NULL,
  "to_address" text NOT NULL,
  "round_trip" boolean NOT NULL DEFAULT false,
  "price" numeric(10, 2) CHECK ("price" >= 0),
  "driver_or_confirmation" text,
  "note" text,
  "outcome" "ride_outcome",
  "outcome_by_id" uuid REFERENCES "users"("id"),
  "outcome_at" timestamptz,
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  CONSTRAINT "ride_outcome_recorded" CHECK (("outcome" IS NULL) = ("outcome_by_id" IS NULL) AND ("outcome" IS NULL) = ("outcome_at" IS NULL)),
  CONSTRAINT "ride_void" CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL) AND ("voided_at" IS NULL) = ("voided_by_id" IS NULL))
);
CREATE INDEX "rides_participant_idx" ON "rides" ("participant_id", "ride_date");

CREATE TABLE "financial_assistance" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "participant_id" uuid NOT NULL REFERENCES "participants"("id"),
  "episode_id" uuid NOT NULL REFERENCES "episodes"("id"),
  "kind" "financial_assistance_kind" NOT NULL,
  "given_date" date NOT NULL,
  "amount" numeric(10, 2) NOT NULL CHECK ("amount" > 0),
  "paid_to" text NOT NULL,
  "method" "payment_method" NOT NULL,
  "reference" text,
  "funding_source" text,
  "note" text,
  "document_id" uuid REFERENCES "documents"("id"),
  "recorded_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "voided_at" timestamptz,
  "voided_by_id" uuid REFERENCES "users"("id"),
  "void_reason" text,
  CONSTRAINT "financial_assistance_void" CHECK (("voided_at" IS NULL) = ("void_reason" IS NULL) AND ("voided_at" IS NULL) = ("voided_by_id" IS NULL))
);
CREATE INDEX "financial_assistance_participant_idx" ON "financial_assistance" ("participant_id", "given_date");
