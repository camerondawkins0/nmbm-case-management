-- The ICD-10 codes NMBM bills under are a Settings list (diagnosis_codes),
-- offered when a note is billed. Each item's label is the code itself,
-- in capitals; the API checks its shape, and the database checks it here
-- too, so a hand-written row can't put a name where a code belongs.
ALTER TABLE "config_list_items" DROP CONSTRAINT "config_list_items_list_key_check";
ALTER TABLE "config_list_items" ADD CONSTRAINT "config_list_items_list_key_check" CHECK ("list_key" IN (
  'note_services', 'referral_services', 'referral_partners', 'consent_forms',
  'housing_agreements', 'housing_referral_sources', 'housing_target_populations', 'housing_exit_outcomes',
  'partner_referral_needs', 'care_plan_goal_categories', 'client_tags', 'diagnosis_codes'
));
ALTER TABLE "config_list_items" ADD CONSTRAINT "config_list_items_diagnosis_code" CHECK (
  "list_key" <> 'diagnosis_codes' OR "label" ~ '^[A-Z][0-9][0-9A-Z](\.?[0-9A-Z]{1,4})?$'
);
