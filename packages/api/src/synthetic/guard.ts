import { sql } from "drizzle-orm";
import type { Db } from "@nmbm/db";

// Production holds real people's records (since 2026-12-09). Synthetic
// data there would sit beside them on caseloads, in reports and on
// invoices to health plans, and nothing is ever deleted (hard rule 1), so
// it could never be taken back out. Three independent checks stand
// between this runner and that database; any one of them is enough.
//
// 1. cloudbuild.yaml runs it only when the trigger sets _SEED_SYNTHETIC,
//    which the production trigger never does.
// 2. On Google Cloud, the project it runs in must be the staging one.
// 3. The database must be one the demo seed built (its invented staff are
//    there), or nothing here touches it.
//
// Why not a schema migration: migrations run on every deploy in both
// projects, so one carrying demo people would write them into production.

export const STAGING_PROJECT = "nmbm-dev-cms";

// The demo seed's administrator. Production never has an example.org
// account: sign-in is limited to NMBM's Workspace domain.
export const SYNTHETIC_MARKER_EMAIL = "admin@nmbm.example.org";

export class RefusedError extends Error {}

// Cloud Run sets CLOUD_RUN_JOB in every job it runs, and the metadata
// server answers inside one. Anywhere else (a laptop, CI) there's no
// project to check, and the database check below still applies.
export async function checkProject(
  env: NodeJS.ProcessEnv = process.env,
  fetchProject: () => Promise<string> = metadataProject,
) {
  if (!env.CLOUD_RUN_JOB && !env.K_SERVICE) return;
  let project: string;
  try {
    project = await fetchProject();
  } catch (e) {
    // Can't tell where it is, so it isn't allowed to assume.
    throw new RefusedError(`Refused: running on Google Cloud but couldn't read the project id (${(e as Error).message}).`);
  }
  if (project !== STAGING_PROJECT) {
    throw new RefusedError(`Refused: synthetic data only goes into ${STAGING_PROJECT}, and this is ${project}.`);
  }
}

async function metadataProject() {
  const res = await fetch("http://metadata.google.internal/computeMetadata/v1/project/project-id", {
    headers: { "Metadata-Flavor": "Google" },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`metadata server answered ${res.status}`);
  return (await res.text()).trim();
}

export async function checkDatabase(db: Db) {
  const [{ participants, marker }] = (await db.execute(sql`
    SELECT (SELECT count(*)::int FROM participants) AS participants,
           EXISTS (SELECT 1 FROM users WHERE email = ${SYNTHETIC_MARKER_EMAIL}) AS marker
  `)) as unknown as { participants: number; marker: boolean }[];
  if (!marker && participants > 0) {
    throw new RefusedError(
      `Refused: this database has ${participants} client(s) and wasn't built by the demo seed (no ${SYNTHETIC_MARKER_EMAIL}). ` +
        "Synthetic data only goes into a dev or staging database.",
    );
  }
  if (!marker) {
    // Empty: the steps build on the demo seed's staff and lists.
    throw new RefusedError("Run seed:synthetic on this database first; the synthetic data migrations build on it.");
  }
}
