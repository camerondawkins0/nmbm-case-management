import type { Db } from "@nmbm/db";
import * as everyArea from "./0001-every-area.js";

// In order, each applied once per database and recorded by name in
// synthetic_data.applied. Never rename or edit one that has shipped:
// like a schema migration, a database that has it won't run it again.
// Add the next as 0002-…, and append it here.
export type SyntheticStep = { name: string; run: (db: Db) => Promise<string> };

export const STEPS: SyntheticStep[] = [{ name: "0001_every_area", run: everyArea.run }];
