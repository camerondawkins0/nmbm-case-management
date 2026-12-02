-- The lists other pages offer, kept by NMBM's administrator (config lists),
-- and note templates. Nothing here is ever deleted: an item is retired, and
-- a retired item still names what it named on every record that used it.

CREATE TABLE "config_list_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Which list. The lists are declared in @nmbm/shared (CONFIG_LISTS); a new
  -- one needs a migration here too, on purpose.
  "list_key" text NOT NULL CHECK ("list_key" IN ('note_services', 'referral_services', 'referral_partners', 'consent_forms')),
  "label" text NOT NULL CHECK (length(btrim("label")) BETWEEN 1 AND 120),
  "description" text CHECK ("description" IS NULL OR length("description") <= 300),
  -- A consent form counts as one kind of consent; nothing else has one.
  "consent_type" "consent_type",
  "sort_order" integer NOT NULL DEFAULT 0,
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_by_id" uuid REFERENCES "users"("id"),
  "updated_at" timestamptz,
  "retired_at" timestamptz,
  "retired_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "config_list_items_consent_type_on_forms" CHECK (("list_key" = 'consent_forms') = ("consent_type" IS NOT NULL)),
  CONSTRAINT "config_list_items_retired_by" CHECK (("retired_at" IS NULL) = ("retired_by_id" IS NULL))
);
-- Two active items in a list can't share a name, whatever the case; a
-- retired one can, so a name can be brought back as a new item.
CREATE UNIQUE INDEX "config_list_items_active_label" ON "config_list_items" ("list_key", lower("label")) WHERE "retired_at" IS NULL;
CREATE INDEX "config_list_items_list" ON "config_list_items" ("list_key", "sort_order");

CREATE TABLE "note_templates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" text NOT NULL CHECK (length(btrim("name")) BETWEEN 1 AND 80),
  "body" text NOT NULL CHECK (length(btrim("body")) BETWEEN 1 AND 4000),
  -- What choosing the template also fills in, when it says.
  "service_id" uuid REFERENCES "config_list_items"("id"),
  "contact_result" "contact_result",
  "sort_order" integer NOT NULL DEFAULT 0,
  "created_by_id" uuid NOT NULL REFERENCES "users"("id"),
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_by_id" uuid REFERENCES "users"("id"),
  "updated_at" timestamptz,
  "retired_at" timestamptz,
  "retired_by_id" uuid REFERENCES "users"("id"),
  CONSTRAINT "note_templates_retired_by" CHECK (("retired_at" IS NULL) = ("retired_by_id" IS NULL))
);
CREATE UNIQUE INDEX "note_templates_active_name" ON "note_templates" (lower("name")) WHERE "retired_at" IS NULL;

-- What a contact was for. Nullable: notes written before this, and notes
-- at an organization with no services listed, have none.
ALTER TABLE "notes" ADD COLUMN "service_id" uuid REFERENCES "config_list_items"("id");
