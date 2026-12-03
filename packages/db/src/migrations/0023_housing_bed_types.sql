-- What kind of bed each one is: emergency, transitional or interim. Beds
-- that exist already were all one kind until now, and interim is the kind
-- the board was ported as, so they start interim for an administrator to
-- correct on the Rooms and beds tab.
CREATE TYPE "housing_bed_type" AS ENUM ('emergency', 'transitional', 'interim');
--> statement-breakpoint
ALTER TABLE "housing_beds" ADD COLUMN "bed_type" "housing_bed_type" NOT NULL DEFAULT 'interim';
--> statement-breakpoint
-- The kind of bed a placement was in, so reclassifying a bed later
-- doesn't change what a finished stay counted as. Nullable: the previous
-- release, still serving while this deploys, places people without it,
-- and those rows read through the bed's type.
ALTER TABLE "housing_stays" ADD COLUMN "bed_type" "housing_bed_type";
--> statement-breakpoint
UPDATE "housing_stays" s SET "bed_type" = b."bed_type" FROM "housing_beds" b WHERE b."id" = s."bed_id";
