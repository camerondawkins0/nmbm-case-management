import { sql } from "drizzle-orm";
import { createDb, closeDb, type Db } from "@nmbm/db";
import { checkDatabase, checkProject, RefusedError } from "./guard.js";
import { STEPS, type SyntheticStep } from "./steps/index.js";

// Synthetic data migrations: numbered steps of demo data for dev and
// staging, each applied once and recorded, like the schema's own
// migrations. The demo seed (seed:synthetic) only runs on an empty
// database, so without these a feature built after staging was seeded
// would never get demo data there short of wiping it.
//
// They live in the api package, not beside the seed, so a step can go
// through the same service code the pages call: an invoice made here is
// the invoice the Billing page would make, file and all.
//
// The record is kept in its own schema, which only a database that has
// had synthetic data ever has.

export type StepResult = { name: string; summary: string };

export async function applySyntheticData(db: Db, opts: { log?: (line: string) => void; steps?: SyntheticStep[] } = {}) {
  const log = opts.log ?? (() => {});
  await checkDatabase(db);
  // Checked first rather than IF NOT EXISTS, whose notices fill the
  // deploy log on every run.
  const [{ exists }] = (await db.execute(
    sql`SELECT to_regclass('synthetic_data.applied') IS NOT NULL AS exists`,
  )) as unknown as { exists: boolean }[];
  if (!exists) {
    await db.execute(sql`CREATE SCHEMA synthetic_data`);
    await db.execute(sql`CREATE TABLE synthetic_data.applied (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  }

  const applied: StepResult[] = [];
  for (const step of opts.steps ?? STEPS) {
    const done = await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      // Two deploys running this at once wait for each other instead of
      // both adding the same people.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('synthetic_data'))`);
      const seen = (await tx.execute(sql`SELECT 1 FROM synthetic_data.applied WHERE name = ${step.name}`)) as unknown as unknown[];
      if (seen.length > 0) return null;
      // All or nothing: a step half-applied would be skipped next time
      // with its other half missing.
      const summary = await step.run(tx);
      await tx.execute(sql`INSERT INTO synthetic_data.applied (name) VALUES (${step.name})`);
      return summary;
    });
    if (done === null) continue;
    log(`${step.name}: ${done}`);
    applied.push({ name: step.name, summary: done });
  }
  return applied;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  await checkProject();
  const db = createDb(url);
  try {
    const applied = await applySyntheticData(db, { log: (line) => console.log(line) });
    console.log(applied.length === 0 ? "Synthetic data is up to date." : `Applied ${applied.length} synthetic data migration(s).`);
  } finally {
    await closeDb(db);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    // A refusal is the guard working, not a failed deploy: say why and
    // stop, without the stack.
    if (err instanceof RefusedError) {
      console.error(err.message);
      process.exit(2);
    }
    console.error(err);
    process.exit(1);
  });
}
