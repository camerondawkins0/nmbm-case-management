-- Subcategories under a note service (Cameron, 2026-12-22): an overall
-- service, then the options within it, so reports can break a service
-- down. A subcategory is an item of the same list with a parent, and a
-- note points at whichever was chosen, so the service a note counts
-- under is always read through it and the two can't disagree.
--
-- Note services only, and one level deep.
ALTER TABLE "config_list_items" ADD COLUMN "parent_id" uuid REFERENCES "config_list_items"("id");
ALTER TABLE "config_list_items" ADD CONSTRAINT "config_list_items_parent_on_services" CHECK (
  "parent_id" IS NULL OR ("list_key" = 'note_services' AND "parent_id" <> "id")
);
CREATE INDEX "config_list_items_parent" ON "config_list_items" ("parent_id") WHERE "parent_id" IS NOT NULL;

-- A name is taken among its siblings, not across the whole list: "Other"
-- can sit under every service. The zero id stands in for no parent, since
-- a unique index counts every null as different.
DROP INDEX "config_list_items_active_label";
CREATE UNIQUE INDEX "config_list_items_active_label" ON "config_list_items"
  ("list_key", COALESCE("parent_id", '00000000-0000-0000-0000-000000000000'::uuid), lower("label"))
  WHERE "retired_at" IS NULL;

-- One level deep, whichever way round it's tried: under a subcategory, or
-- moving a service that has subcategories of its own. FOR SHARE makes a
-- move of the parent wait for this one, so two at once can't do it either.
CREATE FUNCTION config_list_items_one_level() RETURNS trigger AS $$
DECLARE
  parent record;
BEGIN
  IF NEW."parent_id" IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT i."list_key", i."parent_id" INTO parent FROM "config_list_items" i WHERE i."id" = NEW."parent_id" FOR SHARE;
  IF parent."list_key" IS DISTINCT FROM NEW."list_key" OR parent."parent_id" IS NOT NULL THEN
    RAISE EXCEPTION 'A subcategory goes under a service of the same list' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "config_list_items" c WHERE c."parent_id" = NEW."id") THEN
    RAISE EXCEPTION 'A service with subcategories cannot go under another' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "config_list_items_one_level" BEFORE INSERT OR UPDATE OF "parent_id", "list_key" ON "config_list_items"
  FOR EACH ROW EXECUTE FUNCTION config_list_items_one_level();
