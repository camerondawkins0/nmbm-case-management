-- DHCS's HCPCS Level II coding guidance for ECM and Community Supports
-- (version 1.3, January 2026), in full. 0037 seeded only the nine ECM
-- codes a billed note is coded as; this adds every Community Supports
-- code, with DHCS's service name and billing unit for each row.
--
-- Community Supports codes are reference data here: a billed note is
-- only ever coded as ECM (findCode reads program = 'ecm'), so nothing a
-- running deploy does changes until Community Supports billing is built.

CREATE TYPE "hcpcs_program" AS ENUM ('ecm', 'community_supports');

ALTER TABLE "ecm_hcpcs_codes"
  ADD COLUMN "program" "hcpcs_program" NOT NULL DEFAULT 'ecm',
  ADD COLUMN "service" text,
  ADD COLUMN "unit" text,
  ADD COLUMN "billing_note" text;

UPDATE "ecm_hcpcs_codes" SET
  "service" = 'Enhanced Care Management',
  "unit" = CASE "event_type"
    WHEN 'outreach' THEN 'Per attempt'
    WHEN 'team_conference' THEN 'Per conference'
  END;

ALTER TABLE "ecm_hcpcs_codes" ALTER COLUMN "service" SET NOT NULL;

-- A Community Supports code isn't worked out from a note, so it has no
-- event type; an ECM code always has one.
ALTER TABLE "ecm_hcpcs_codes" ALTER COLUMN "event_type" DROP NOT NULL;
ALTER TABLE "ecm_hcpcs_codes" ADD CONSTRAINT "ecm_hcpcs_codes_event_type"
  CHECK (("program" = 'ecm') = ("event_type" IS NOT NULL));
ALTER TABLE "ecm_hcpcs_codes" ADD CONSTRAINT "ecm_hcpcs_codes_ecm_only_fields"
  CHECK ("program" = 'ecm' OR ("staff_type" IS NULL AND "modality" IS NULL));

-- The one-live-code-per-combination rule is ECM's alone: every Community
-- Supports row has no combination, and would collide with G9007's.
DROP INDEX "ecm_hcpcs_codes_one_live";
CREATE UNIQUE INDEX "ecm_hcpcs_codes_one_live" ON "ecm_hcpcs_codes" ("event_type", "staff_type", "modality")
  NULLS NOT DISTINCT WHERE "active" AND "program" = 'ecm';
-- And one live row per code and modifiers, across the whole table.
CREATE UNIQUE INDEX "ecm_hcpcs_codes_code_live" ON "ecm_hcpcs_codes" ("hcpcs_code", "modifier")
  NULLS NOT DISTINCT WHERE "active";

INSERT INTO "ecm_hcpcs_codes" ("program", "service", "hcpcs_code", "modifier", "description", "unit", "billing_note", "dhcs_guidance_version") VALUES
  ('community_supports', 'Housing Transition Navigation Services', 'H0043', 'U6', 'Supported housing', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Housing Transition Navigation Services', 'H2016', 'U6', 'Comprehensive community support services', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Housing Deposits', 'H0044', 'U2', 'Supported housing', 'Per month', 'Report the deposit amounts', '2026-01'),
  ('community_supports', 'Housing Tenancy and Sustaining Services', 'T2040', 'U6', 'Financial management, self-directed', 'Per 15 minutes', NULL, '2026-01'),
  ('community_supports', 'Housing Tenancy and Sustaining Services', 'T2050', 'U6', 'Financial management, self-directed', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Housing Tenancy and Sustaining Services', 'T2041', 'U6', 'Supports brokerage, self-directed', 'Per 15 minutes', NULL, '2026-01'),
  ('community_supports', 'Housing Tenancy and Sustaining Services', 'T2051', 'U6', 'Supports brokerage, self-directed', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Housing outreach (navigation, deposits, tenancy)', 'T1016', 'U8', 'Outreach to start housing services, in person', 'Per 15 minutes', 'Before services start only; report reached and not reached; at least 8 minutes for the first unit', '2026-01'),
  ('community_supports', 'Housing outreach (navigation, deposits, tenancy)', 'T1016', 'U8,GQ', 'Outreach to start housing services, by phone or electronically', 'Per 15 minutes', 'Before services start only; report reached and not reached; at least 8 minutes for the first unit', '2026-01'),
  ('community_supports', 'Short-Term Post-Hospitalization Housing', 'H0043', 'U3', 'Supported housing', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Short-Term Post-Hospitalization Housing', 'H0044', 'U3', 'Supported housing', 'Per month', NULL, '2026-01'),
  ('community_supports', 'Recuperative Care (Medical Respite)', 'T2033', 'U6', 'Residential care, waiver', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Respite Services', 'H0045', 'U6', 'Respite care, not in the home', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Respite Services', 'S5151', 'U6', 'Unskilled respite care, not hospice', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Respite Services', 'S9125', 'U6', 'Respite care, in the home', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Day Habilitation Programs', 'T2012', 'U6', 'Habilitation, educational', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Day Habilitation Programs', 'T2014', 'U6', 'Habilitation, prevocational', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Day Habilitation Programs', 'T2018', 'U6', 'Habilitation, supported employment', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Day Habilitation Programs', 'T2020', 'U6', 'Day habilitation', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Day Habilitation Programs', 'H2014', 'U6', 'Skills training and development', 'Per 15 minutes', NULL, '2026-01'),
  ('community_supports', 'Day Habilitation Programs', 'H2038', 'U6', 'Skills training and development', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Day Habilitation Programs', 'H2024', 'U6', 'Supported employment', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Day Habilitation Programs', 'H2026', 'U6', 'Ongoing support to maintain employment', 'Per diem', NULL, '2026-01'),
  ('community_supports', 'Nursing Facility Transition/Diversion to Assisted Living Facilities', 'T2038', 'U4', 'Community transition, waiver', 'Per service', 'Billed amounts required', '2026-01'),
  ('community_supports', 'Nursing Facility Transition/Diversion to Assisted Living Facilities', 'H2022', 'U5', 'Community-based wraparound services', 'Per diem', 'Billed amounts required', '2026-01'),
  ('community_supports', 'Community Transition Services/Nursing Facility Transition to a Home', 'T2038', 'U5', 'Community transition, waiver', 'Per service', 'Billed amounts required', '2026-01'),
  ('community_supports', 'Community Transition Services/Nursing Facility Transition to a Home', 'H0044', 'U5', 'Supported housing (set-up expenses)', 'Per month', NULL, '2026-01'),
  ('community_supports', 'Personal Care and Homemaker Services', 'S5130', 'U6', 'Homemaker service', 'Per 15 minutes', NULL, '2026-01'),
  ('community_supports', 'Personal Care and Homemaker Services', 'T1019', 'U6', 'Personal care services', 'Per 15 minutes', NULL, '2026-01'),
  ('community_supports', 'Environmental Accessibility Adaptations (Home Modifications)', 'S5165', 'U6', 'Home modifications', 'Per service', 'Billed amounts required', '2026-01'),
  ('community_supports', 'Medically Tailored Meals/Medically Supportive Food', 'S5170', 'U6', 'Home-delivered prepared meals', 'Per meal', NULL, '2026-01'),
  ('community_supports', 'Medically Tailored Meals/Medically Supportive Food', 'S9452', 'U5', 'Nutrition class, individual', 'Per 15 minutes', NULL, '2026-01'),
  ('community_supports', 'Medically Tailored Meals/Medically Supportive Food', 'S9452', 'U6', 'Nutrition class, group', 'Per 15 minutes', NULL, '2026-01'),
  ('community_supports', 'Medically Tailored Meals/Medically Supportive Food', 'S9470', 'U6', 'Nutritional assessment', 'Per 15 minutes', NULL, '2026-01'),
  ('community_supports', 'Medically Tailored Meals/Medically Supportive Food', 'S9977', 'U4', 'Produce prescription, box', 'Per week', NULL, '2026-01'),
  ('community_supports', 'Medically Tailored Meals/Medically Supportive Food', 'S9977', 'U5', 'Produce prescription, retail', 'Per week', NULL, '2026-01'),
  ('community_supports', 'Medically Tailored Meals/Medically Supportive Food', 'S9977', 'U6', 'Medically tailored groceries', 'Per week', NULL, '2026-01'),
  ('community_supports', 'Medically Tailored Meals/Medically Supportive Food', 'S9977', 'U7', 'Medically supportive groceries', 'Per week', NULL, '2026-01'),
  ('community_supports', 'Medically Tailored Meals/Medically Supportive Food', 'S9977', 'U8', 'Food pharmacy', 'Per session', NULL, '2026-01'),
  ('community_supports', 'Medically Tailored Meals/Medically Supportive Food', 'S9977', 'U9', 'Healthy food vouchers', 'Per month', NULL, '2026-01'),
  ('community_supports', 'Sobering Centers', 'H0014', 'U6', 'Ambulatory detoxification', NULL, NULL, '2026-01'),
  ('community_supports', 'Asthma Remediation', 'S5165', 'U5', 'Home modifications', 'Per service', NULL, '2026-01');
