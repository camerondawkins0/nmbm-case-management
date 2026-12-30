import { describe, it, expect, beforeAll, afterAll, inject } from "vitest";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isNotNull, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { REPORT_AREAS, tallyArea } from "@nmbm/shared";
import { createDb, closeDb, feedbackItems, incomingReferrals, type Db } from "@nmbm/db";
import { answersFor } from "../src/modules/incoming-referrals/outreach.js";
import { resolveScope } from "../src/lib/caseload.js";
import { report } from "../src/modules/compliance/report.js";
import { applySyntheticData } from "../src/synthetic/run.js";
import { checkProject, RefusedError, STAGING_PROJECT } from "../src/synthetic/guard.js";
import { startApp, signIn } from "./support/app.js";
import { admit, staff } from "./support/fixtures.js";

// The synthetic data migrations: demo data for dev and staging that
// must never reach production, where real people's records are. Run
// against a database of their own, built as staging's is: migrations,
// reference data, then the demo seed.

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const name = `nmbm_synthetic_${Date.now()}_${process.pid}`;
const url = new URL(inject("databaseUrl"));
url.pathname = `/${name}`;
const syntheticUrl = url.toString();

let db: Db;
let refusedBeforeSeed: unknown;
let first: Awaited<ReturnType<typeof applySyntheticData>>;
let second: Awaited<ReturnType<typeof applySyntheticData>>;

const count = async (query: ReturnType<typeof sql>) =>
  ((await db.execute(query)) as unknown as { n: number }[])[0]!.n;

beforeAll(async () => {
  const admin = createDb(inject("databaseUrl"));
  await admin.execute(sql.raw(`CREATE DATABASE "${name}"`));
  await closeDb(admin);
  const env = { ...process.env, DATABASE_URL: syntheticUrl };
  execSync("npm run -s -w @nmbm/db migrate", { cwd: repoRoot, env, stdio: "pipe" });
  execSync("npm run -s -w @nmbm/db seed:reference", { cwd: repoRoot, env, stdio: "pipe" });
  db = createDb(syntheticUrl);
  refusedBeforeSeed = await applySyntheticData(db).catch((e) => e);
  execSync("npm run -s -w @nmbm/db seed:synthetic", { cwd: repoRoot, env, stdio: "pipe" });
  first = await applySyntheticData(db);
  second = await applySyntheticData(db);
}, 120_000);

afterAll(async () => {
  if (db) await closeDb(db);
  const admin = createDb(inject("databaseUrl"));
  await admin.execute(sql.raw(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
  await closeDb(admin);
});

describe("never production", () => {
  it("refuses a database with clients the demo seed didn't make, and writes nothing", async () => {
    // The shared test database: real-shaped clients, no demo staff.
    const { app, db: shared } = await startApp();
    try {
      const worker = await staff(shared, "community_health_worker");
      await admit(shared, { workerId: worker.id, actorId: worker.id });
      const before = await shared.execute(sql`SELECT count(*)::int AS n FROM participants`);
      const err = await applySyntheticData(shared).catch((e) => e);
      expect(err).toBeInstanceOf(RefusedError);
      expect(String(err.message)).toMatch(/wasn't built by the demo seed/);
      expect(await shared.execute(sql`SELECT count(*)::int AS n FROM participants`)).toEqual(before);
      const schema = (await shared.execute(sql`SELECT to_regclass('synthetic_data.applied') AS t`)) as unknown as { t: string | null }[];
      expect(schema[0]!.t).toBeNull();
    } finally {
      await app.close();
    }
  });

  it("refuses an empty database until the demo seed has run", () => {
    expect(refusedBeforeSeed).toBeInstanceOf(RefusedError);
    expect(String((refusedBeforeSeed as Error).message)).toMatch(/seed:synthetic/);
  });

  it("on Google Cloud, runs only in the staging project", async () => {
    const onCloudRun = { CLOUD_RUN_JOB: "nmbm-release" };
    await expect(checkProject({}, async () => "nmbm-cms-1226-gardena")).resolves.toBeUndefined();
    await expect(checkProject(onCloudRun, async () => STAGING_PROJECT)).resolves.toBeUndefined();
    await expect(checkProject(onCloudRun, async () => "nmbm-cms-1226-gardena")).rejects.toThrow(/only goes into nmbm-dev-cms/);
    await expect(checkProject({ K_SERVICE: "nmbm-app" }, async () => "nmbm-cms-1226-gardena")).rejects.toThrow(RefusedError);
    // Can't tell where it is: not allowed to assume.
    await expect(
      checkProject(onCloudRun, async () => {
        throw new Error("timeout");
      }),
    ).rejects.toThrow(/couldn't read the project id/);
  });
});

describe("applied like migrations", () => {
  it("applies each step once, and records it", async () => {
    expect(first.map((s) => s.name)).toEqual(["0001_every_area", "0002_community_supports_billing", "0003_client_assistance", "0004_service_subcategories", "0005_first_outreach", "0006_compliance_report", "0007_housing_work_notes"]);
    expect(second).toEqual([]);
    expect(await count(sql`SELECT count(*)::int AS n FROM participants`)).toBe(12 + 24);
    expect(await count(sql`SELECT count(*)::int AS n FROM synthetic_data.applied`)).toBe(7);
  });

  it("leaves nothing behind from a step that fails partway", async () => {
    const before = await count(sql`SELECT count(*)::int AS n FROM feedback_items`);
    const failing = {
      name: "9999_fails",
      run: async (tx: Db) => {
        const [anyone] = (await tx.execute(sql`SELECT id FROM users LIMIT 1`)) as unknown as { id: string }[];
        await tx.insert(feedbackItems).values({ submittedById: anyone!.id, category: "other", subject: "half", description: "half" });
        throw new Error("boom");
      },
    };
    await expect(applySyntheticData(db, { steps: [failing] })).rejects.toThrow("boom");
    expect(await count(sql`SELECT count(*)::int AS n FROM feedback_items`)).toBe(before);
    expect(await count(sql`SELECT count(*)::int AS n FROM synthetic_data.applied WHERE name = '9999_fails'`)).toBe(0);
  });
});

describe("0001 on a database an older demo seed built", () => {
  // Staging was seeded weeks before this step existed, by a seed that
  // had fewer staff and none of the newer Settings lists. The first
  // deploy failed on exactly that (no SOAP template to write from).
  // This is the barest such database: the seed's administrator, one
  // client, nothing else.
  const sparseName = `${name}_sparse`;
  const sparse = new URL(syntheticUrl);
  sparse.pathname = `/${sparseName}`;
  let sparseDb: Db;

  beforeAll(async () => {
    const admin = createDb(inject("databaseUrl"));
    await admin.execute(sql.raw(`CREATE DATABASE "${sparseName}"`));
    await closeDb(admin);
    const env = { ...process.env, DATABASE_URL: sparse.toString() };
    execSync("npm run -s -w @nmbm/db migrate", { cwd: repoRoot, env, stdio: "pipe" });
    execSync("npm run -s -w @nmbm/db seed:reference", { cwd: repoRoot, env, stdio: "pipe" });
    sparseDb = createDb(sparse.toString());
    await sparseDb.execute(sql`INSERT INTO users (email, display_name) VALUES ('admin@nmbm.example.org', 'Sam Okafor')`);
    await sparseDb.execute(sql`INSERT INTO participants (first_name, last_name, date_of_birth) VALUES ('Andre', 'Willis', '1984-03-12')`);
  }, 120_000);

  afterAll(async () => {
    if (sparseDb) await closeDb(sparseDb);
    const admin = createDb(inject("databaseUrl"));
    await admin.execute(sql.raw(`DROP DATABASE IF EXISTS "${sparseName}" WITH (FORCE)`));
    await closeDb(admin);
  });

  it("adds the staff, lists and templates it needs, and applies", async () => {
    const applied = await applySyntheticData(sparseDb);
    // 0002 bills housing work, and this database has none: it still
    // applies, with only the contract and its rates.
    expect(applied.map((s) => s.name)).toEqual(["0001_every_area", "0002_community_supports_billing", "0003_client_assistance", "0004_service_subcategories", "0005_first_outreach", "0006_compliance_report", "0007_housing_work_notes"]);
    const n = async (q: string) => ((await sparseDb.execute(sql.raw(`SELECT count(*)::int AS n FROM ${q}`))) as unknown as { n: number }[])[0]!.n;
    expect(await n(`participants`)).toBe(1 + 24);
    expect(await n(`users WHERE email = 'b.ward@nmbm.example.org'`)).toBe(1);
    expect(await n(`note_templates WHERE form IS NOT NULL`)).toBe(3);
    expect(await n(`notes WHERE clinical_form IS NOT NULL`)).toBeGreaterThan(0);
    expect(await n(`config_list_items WHERE list_key = 'client_tags'`)).toBe(3);
    expect(await n(`housing_stays WHERE exit_date IS NOT NULL`)).toBe(2);
    expect(await n(`ecm_invoices`)).toBeGreaterThan(0);
  });
});

describe("0002: Community Supports billing", () => {
  it("puts the housing authorizations under a contract, bills their work and deposits, and invoices before this month", async () => {
    expect(await count(sql`SELECT count(*)::int AS n FROM cs_authorizations WHERE status = 'approved' AND voided_at IS NULL AND contract_id IS NULL`)).toBe(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM cs_rates WHERE retired_at IS NULL`)).toBe(6);
    expect(await count(sql`SELECT count(*)::int AS n FROM cs_billing_lines WHERE housing_service_id IS NOT NULL`)).toBeGreaterThan(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM cs_billing_lines WHERE deposit_id IS NOT NULL`)).toBeGreaterThan(0);
    expect(await count(sql`SELECT count(*)::int AS n FROM ecm_invoices WHERE program = 'community_supports' AND file_csv LIKE '%Authorization number%'`)).toBe(1);
  });
});

describe("0003: appointments, transportation and financial assistance", () => {
  it("gives the open clients some of each, in every state, recorded by their own case manager", async () => {
    const n = async (q: string) => count(sql.raw(`SELECT count(*)::int AS n FROM ${q}`));
    expect(await n(`appointments WHERE outcome = 'kept'`)).toBeGreaterThan(0);
    expect(await n(`appointments WHERE outcome IS NULL AND appointment_date < CURRENT_DATE - 1`)).toBeGreaterThan(0);
    expect(await n(`appointments WHERE appointment_date > CURRENT_DATE`)).toBeGreaterThan(0);
    expect(await n(`rides WHERE appointment_id IS NOT NULL AND price IS NOT NULL`)).toBeGreaterThan(0);
    expect(await n(`financial_assistance`)).toBeGreaterThan(0);
    expect(await n(`appointments a WHERE NOT EXISTS (SELECT 1 FROM assignments s WHERE s.participant_id = a.participant_id AND s.worker_id = a.recorded_by_id AND s.ended_at IS NULL)`)).toBe(0);
  });
});

describe("0004: note service subcategories", () => {
  it("breaks three services down, puts most of their notes under a subcategory and leaves some at the service", async () => {
    const n = async (q: string) => count(sql.raw(`SELECT count(*)::int AS n FROM ${q}`));
    expect(await n(`(SELECT DISTINCT parent_id FROM config_list_items WHERE parent_id IS NOT NULL) x`)).toBe(3);
    const under = await n(`notes n JOIN config_list_items s ON s.id = n.service_id WHERE s.parent_id IS NOT NULL`);
    const at = await n(`notes n WHERE EXISTS (SELECT 1 FROM config_list_items c WHERE c.parent_id = n.service_id)`);
    expect(at).toBeGreaterThan(0);
    expect(under).toBeGreaterThan(at);
  });
});

describe("0007: housing work written as notes", () => {
  it("marks three subcategories, and leaves notes on the log, billed, and waiting on a request", async () => {
    const n = async (q: string) => count(sql.raw(`SELECT count(*)::int AS n FROM ${q}`));
    expect(await n(`config_list_items WHERE housing_services IS NOT NULL`)).toBe(3);
    const logged = await n(`housing_services WHERE note_id IS NOT NULL AND voided_at IS NULL`);
    const billed = await n(`cs_billing_lines l JOIN housing_services s ON s.id = l.housing_service_id JOIN notes n ON n.id = s.note_id WHERE n.status = 'approved'`);
    expect(billed).toBeGreaterThan(0);
    expect(logged).toBeGreaterThan(billed);
    expect(await n(`notes n WHERE n.work_minutes IS NOT NULL AND NOT EXISTS (SELECT 1 FROM housing_services s WHERE s.note_id = n.id)
      AND EXISTS (SELECT 1 FROM cs_authorizations a WHERE a.episode_id = n.episode_id AND a.status = 'requested')`)).toBe(3);
  });
});

describe("0005: first outreach on health plan referrals", () => {
  it("has a referral in every state the 72 hours can be in, in the queue and on clients' records", async () => {
    const rows = await db.select().from(incomingReferrals).where(isNotNull(incomingReferrals.receivedAt));
    const states = [...(await answersFor(db, rows)).values()].map((a) => a.state);
    for (const state of ["on_time", "late", "missed", "due"]) expect(states).toContain(state);
    expect(rows.some((r) => r.participantId)).toBe(true);
    expect(rows.some((r) => r.status === "new" && r.priority === "urgent")).toBe(true);
  });
});

describe("0006: the compliance report", () => {
  it("has every topic set up, and something met and something missing in each area that's checked", async () => {
    const [admin] = (await db.execute(sql`SELECT id FROM users WHERE email = 'admin@nmbm.example.org'`)) as unknown as { id: string }[];
    const { notSetUp, clients } = await report(db, { ...(await resolveScope(db, admin!.id)), canReadAll: true });
    expect(notSetUp).toEqual([]);
    for (const area of REPORT_AREAS) {
      const t = tallyArea(clients, area);
      if (area === "justice" || area === "transitions") expect([area, t.percent]).toEqual([area, null]);
      else expect([area, t.met > 0, t.not_met > 0]).toEqual([area, true, true]);
    }
  });
});

describe("0001: every area has something in it", () => {
  it("fills each area built since the demo seed", async () => {
    const n = async (q: string) => count(sql.raw(`SELECT count(*)::int AS n FROM ${q}`));
    expect(await n(`participants WHERE external_id IS NOT NULL`)).toBeGreaterThan(0);
    expect(await n(`participants WHERE prior_authorization_number IS NOT NULL`)).toBeGreaterThan(0);
    expect(await n(`participant_tags`)).toBeGreaterThan(20);
    expect(await n(`intake_forms WHERE is_default`)).toBe(1);
    expect(await n(`intakes WHERE completed_at IS NOT NULL`)).toBe(22);
    expect(await n(`intake_signatures`)).toBeGreaterThan(0);
    expect(await n(`consents WHERE intake_id IS NOT NULL`)).toBeGreaterThan(0);
    for (const form of ["soap", "dap", "girp"]) expect(await n(`notes WHERE clinical_form = '${form}'`)).toBeGreaterThan(0);
    // Entered late: written days after the date of service.
    expect(await n(`notes WHERE (created_at AT TIME ZONE 'America/Los_Angeles')::date > service_date`)).toBeGreaterThan(0);
    expect(await n(`notes WHERE status = 'needs_revision'`)).toBeGreaterThan(0);
    expect(await n(`care_plan_goals WHERE outcome IS NOT NULL`)).toBeGreaterThan(0);
    expect(await n(`ecm_enrollments WHERE disenrollment_date IS NOT NULL`)).toBeGreaterThan(0);
    expect(await n(`ecm_encounters WHERE invoice_id IS NULL AND voided_at IS NULL`)).toBeGreaterThan(0);
    expect(await n(`ecm_encounters WHERE voided_at IS NOT NULL`)).toBe(1);
    expect(await n(`ecm_invoices WHERE status = 'paid'`)).toBeGreaterThan(0);
    expect(await n(`ecm_invoices WHERE status = 'submitted'`)).toBeGreaterThan(0);
    expect(await n(`assessment_kiosk_sessions WHERE intake_id IS NOT NULL`)).toBe(1);
    expect(await n(`assessment_kiosk_sessions WHERE submitted_at IS NOT NULL`)).toBeGreaterThan(0);
    expect(await n(`assessment_links WHERE intake_id IS NOT NULL`)).toBe(1);
    expect(await n(`housing_stays s JOIN housing_beds b ON b.id = s.bed_id JOIN housing_rooms r ON r.id = b.room_id JOIN housing_sites h ON h.id = r.site_id WHERE h.name = 'Example Commons'`)).toBe(6);
    expect(await n(`housing_stay_reviews`)).toBeGreaterThan(0);
    expect(await n(`housing_month_notes`)).toBeGreaterThan(0);
    expect(await n(`staff_invites WHERE accepted_at IS NULL AND withdrawn_at IS NULL`)).toBe(2);
    expect(await n(`staff_invites WHERE accepted_at IS NOT NULL`)).toBe(1);
    expect(await n(`staff_invites WHERE withdrawn_at IS NOT NULL`)).toBe(1);
    expect(await n(`incoming_referrals WHERE status = 'admitted' AND plan_feed IS NULL`)).toBe(1 + 3);
    expect(await n(`incoming_referrals WHERE partner_link_id IS NOT NULL`)).toBe(2);
    expect(await n(`saved_reports`)).toBe(4);
    expect(await n(`feedback_items`)).toBe(4);
    expect(await n(`session_attendance`)).toBeGreaterThan(0);
    // Nobody real: every account is the demo domain's.
    expect(await n(`users WHERE email NOT LIKE '%@nmbm.example.org'`)).toBe(0);
  });

  it("reads back through the app as each role would see it", async () => {
    const { app } = await startApp({ DATABASE_URL: syntheticUrl });
    try {
      // A CHW's caseload is theirs only (U5), demo data or not.
      const kofi = await signIn(app as FastifyInstance, "k.osei@nmbm.example.org");
      const mine = await kofi.get("/api/participants");
      expect(mine.status).toBe(200);
      const rows = (Array.isArray(mine.body) ? mine.body : mine.body.participants) as { workerName: string }[];
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.workerName === "Kofi Osei")).toBe(true);

      // The invoice file the billing coordinator downloads has its lines.
      const bea = await signIn(app as FastifyInstance, "b.ward@nmbm.example.org");
      const invoices = await bea.get("/api/billing/invoices");
      expect(invoices.status).toBe(200);
      const file = await bea.post(`/api/billing/invoices/${invoices.body[0].id}/file`);
      expect(file.status).toBe(200);
      expect(String(file.body).trim().split("\n").length).toBe(invoices.body[0].encounterCount + 1);

      // Every saved report runs for the person who owns it.
      const saved = (await db.execute(sql`SELECT r.definition, u.email FROM saved_reports r JOIN users u ON u.id = r.owner_id`)) as unknown as {
        definition: unknown;
        email: string;
      }[];
      for (const report of saved) {
        const owner = await signIn(app as FastifyInstance, report.email);
        const res = await owner.post("/api/reports/run", report.definition);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(res.body.rows.length).toBeGreaterThan(0);
      }
    } finally {
      await app.close();
    }
  });
});
