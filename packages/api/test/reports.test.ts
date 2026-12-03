import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, consents, participants, savedReports } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, contacts, isoDaysAgo } from "./support/fixtures.js";

// The report builder: who can run, download, name and share; that a
// report only ever holds the clients the person running it can see;
// that the SQL it builds takes nothing from the request but values; and
// that a download is formula-safe and logged.

let app: FastifyInstance;
let db: Db;
let director: Client;
let directorId: string;
let chw: Client;
// Two caseload workers, each with a reporting role of their own.
let workerA: { id: string; displayName: string };
let workerB: { id: string; displayName: string };
let reporterA: Client; // reports.run, own caseload only
let clientsA: { participantId: string; episodeId: string }[];
let clientB: { participantId: string; episodeId: string };

const byWorker = (name: string) => ({ column: "case_manager", op: "eq", value: name });

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  chw = await signIn(app, (await staff(db, "community_health_worker")).email);

  // A worker who also builds reports: notes.write so they can hold a
  // caseload, read.own so the caseload is all they see.
  const a = await staffWith(db, ["participants.read.own", "notes.write", "reports.run", "reports.export"]);
  workerA = a;
  reporterA = await signIn(app, a.email);
  workerB = await staffWith(db, ["participants.read.own", "notes.write"]);

  clientsA = [
    await admit(db, { workerId: a.id, actorId: d.id, payer: "molina" }),
    await admit(db, { workerId: a.id, actorId: d.id, payer: "kaiser" }),
  ];
  clientB = await admit(db, { workerId: workerB.id, actorId: d.id });
  await contacts(db, { ...clientsA[0]!, authorId: a.id }, ["contacted", "no_contact"]);
  await contacts(db, { ...clientsA[1]!, authorId: a.id }, ["contacted", "contacted"]);
  await contacts(db, { ...clientB, authorId: workerB.id }, ["contacted"]);
});

afterAll(async () => {
  await app.close();
});

describe("who can use reports", () => {
  it("needs reports.run to build or run one, and reports.export to download", async () => {
    expect((await chw.get("/api/reports/subjects")).status).toBe(403);
    expect((await chw.post("/api/reports/run", { subject: "clients", columns: ["client_ref"] })).status).toBe(403);

    const runOnly = await signIn(app, (await staffWith(db, ["participants.read.all", "reports.run"])).email);
    expect((await runOnly.post("/api/reports/run", { subject: "clients", columns: ["client_ref"] })).status).toBe(200);
    expect((await runOnly.post("/api/reports/export", { subject: "clients", columns: ["client_ref"] })).status).toBe(403);
  });

  it("offers referrals received only to people who work the referrals queue", async () => {
    const noQueue = await signIn(app, (await staffWith(db, ["participants.read.all", "reports.run"])).email);
    const subjects = (await noQueue.get("/api/reports/subjects")).body.subjects.map((s: { key: string }) => s.key);
    expect(subjects).toContain("clients");
    expect(subjects).not.toContain("incoming_referrals");
    expect((await noQueue.post("/api/reports/run", { subject: "incoming_referrals", columns: ["received"] })).status).toBe(403);

    const all = (await director.get("/api/reports/subjects")).body;
    expect(all.subjects.map((s: { key: string }) => s.key)).toContain("incoming_referrals");
    expect(all.canIdentify).toBe(true);
  });
});

describe("caseload scoping (U5)", () => {
  it("holds only the clients the person running it can see", async () => {
    const res = await reporterA.post("/api/reports/run", { subject: "clients", columns: ["client_ref", "case_manager"] });
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(2);
    expect(res.body.rows.every((r: { case_manager: string }) => r.case_manager === workerA.displayName)).toBe(true);

    // Through a join too: worker B's note isn't in A's contacts report.
    const notes = await reporterA.post("/api/reports/run", { subject: "contacts", columns: ["case_manager"] });
    expect(notes.body.rows).toHaveLength(4);

    // Asking for B's caseload by name gets nothing, not B's clients.
    const asked = await reporterA.post("/api/reports/run", { subject: "clients", columns: ["client_ref"], filters: [byWorker(workerB.displayName)] });
    expect(asked.body.rows).toHaveLength(0);
  });

  it("is empty for an empty caseload, not everyone", async () => {
    const nobody = await signIn(app, (await staffWith(db, ["participants.read.own", "reports.run"])).email);
    const res = await nobody.post("/api/reports/run", { subject: "clients", groupBy: ["status"] });
    expect(res.status).toBe(200);
    expect(res.body.rows).toEqual([]);
  });

  it("covers every caseload for someone who sees every client", async () => {
    const res = await director.post("/api/reports/run", {
      subject: "clients",
      columns: ["client_ref"],
      filters: [byWorker(workerB.displayName)],
    });
    const refs = res.body.rows.map((r: { client_ref: string }) => r.client_ref);
    expect(refs).toContain(clientB.participantId.slice(0, 8).toUpperCase());
  });
});

describe("names in reports", () => {
  it("refuses identifying columns unless names are asked for, as columns or filters", async () => {
    const col = await director.post("/api/reports/run", { subject: "clients", columns: ["last_name"] });
    expect(col.status).toBe(400);
    expect(col.body.message).toMatch(/identifies the client/);
    const filter = await director.post("/api/reports/run", {
      subject: "clients",
      columns: ["client_ref"],
      filters: [{ column: "last_name", op: "contains", value: "P" }],
    });
    expect(filter.status).toBe(400);
    const group = await director.post("/api/reports/run", { subject: "clients", groupBy: ["postal_code"] });
    expect(group.status).toBe(400);
  });

  it("needs reports.identified to ask for them", async () => {
    const res = await reporterA.post("/api/reports/run", { subject: "clients", columns: ["client_ref"], identified: true });
    expect(res.status).toBe(403);
  });

  it("shows them to someone who holds it, and logs the look", async () => {
    const res = await director.post("/api/reports/run", {
      subject: "clients",
      columns: ["last_name", "payer"],
      filters: [byWorker(workerA.displayName), { column: "payer", op: "eq", value: "molina" }],
      identified: true,
    });
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0].payer).toBe("Molina");
    const [p] = await db.select().from(participants).where(eq(participants.id, clientsA[0]!.participantId));
    expect(res.body.rows[0].last_name).toBe(p!.lastName);

    const logged = await db.select().from(auditLog).where(and(eq(auditLog.actorUserId, directorId), eq(auditLog.action, "reports.viewed_identified")));
    expect(logged).toHaveLength(1);
    // What was asked, never the values asked for.
    expect(logged[0]!.detail).toContain("filters on case_manager, payer");
    expect(logged[0]!.detail).not.toContain(workerA.displayName);
  });
});

describe("building the query", () => {
  it("counts rows and distinct clients by a column", async () => {
    const res = await reporterA.post("/api/reports/run", { subject: "contacts", groupBy: ["contact_result"] });
    expect(res.status).toBe(200);
    expect(res.body.columns.map((c: { label: string }) => c.label)).toEqual(["Contact", "Count", "Clients"]);
    expect(res.body.rows).toEqual([
      { contact_result: "Contact made", count: 3, clients: 2 },
      { contact_result: "No contact", count: 1, clients: 1 },
    ]);
  });

  it("limits by the subject's date", async () => {
    const res = await reporterA.post("/api/reports/run", { subject: "stays", columns: ["start_date"], from: isoDaysAgo(11), to: isoDaysAgo(9) });
    expect(res.body.rows).toHaveLength(2);
    const none = await reporterA.post("/api/reports/run", { subject: "stays", columns: ["start_date"], from: isoDaysAgo(5) });
    expect(none.body.rows).toHaveLength(0);
    expect((await reporterA.post("/api/reports/run", { subject: "stays", columns: ["start_date"], from: isoDaysAgo(1), to: isoDaysAgo(5) })).status).toBe(400);
  });

  it("derives consent status from its dates, not the stored status", async () => {
    await db.insert(consents).values({
      participantId: clientsA[0]!.participantId,
      formName: "General consent",
      signedDate: isoDaysAgo(400),
      expiresDate: isoDaysAgo(35),
      status: "active",
    });
    const res = await reporterA.post("/api/reports/run", { subject: "consents", columns: ["form", "status"] });
    expect(res.body.rows).toEqual([{ form: "General consent", status: "Expired" }]);
  });

  // Every column of every subject is SQL nobody else runs: run them all,
  // as rows and as counts, so a typo in the catalog fails here and not
  // on somebody's screen.
  it("runs every column of every subject, as rows and as counts", async () => {
    const { subjects } = (await director.get("/api/reports/subjects")).body;
    expect(subjects.length).toBeGreaterThanOrEqual(16);
    for (const s of subjects as { key: string; columns: { key: string; identified: boolean }[] }[]) {
      const rows = await director.post("/api/reports/run", { subject: s.key, columns: s.columns.map((c) => c.key), identified: true, from: "2000-01-01" });
      expect(rows.status, `${s.key}: ${JSON.stringify(rows.body)}`).toBe(200);
      for (const c of s.columns.filter((c) => !c.identified)) {
        const counts = await director.post("/api/reports/run", { subject: s.key, groupBy: [c.key] });
        expect(counts.status, `${s.key}.${c.key}: ${JSON.stringify(counts.body)}`).toBe(200);
      }
    }
  });

  it("refuses what isn't in the catalog, and values that don't fit the column", async () => {
    const bad = async (body: object) => (await director.post("/api/reports/run", body)).status;
    expect(await bad({ subject: "users", columns: ["email"] })).toBe(400);
    expect(await bad({ subject: "clients", columns: ["password_hash"] })).toBe(400);
    expect(await bad({ subject: "clients", columns: ["p.first_name"] })).toBe(400);
    expect(await bad({ subject: "clients", columns: [] })).toBe(400);
    expect(await bad({ subject: "clients", columns: ["client_ref"], filters: [{ column: "age", op: "gte", value: "1; drop table users" }] })).toBe(400);
    expect(await bad({ subject: "clients", columns: ["client_ref"], filters: [{ column: "age", op: "contains", value: "4" }] })).toBe(400);
    expect(await bad({ subject: "clients", columns: ["client_ref"], filters: [{ column: "admitted_on", op: "gte" }] })).toBe(400);
  });

  it("treats a filter's text as text, not as a pattern", async () => {
    const res = await reporterA.post("/api/reports/run", {
      subject: "clients",
      columns: ["client_ref"],
      filters: [{ column: "case_manager", op: "contains", value: "%" }],
    });
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(0);
  });
});

describe("downloading", () => {
  it("is a formula-safe CSV in the words on screen, logged", async () => {
    await db.update(participants).set({ city: '=HYPERLINK("x")' }).where(eq(participants.id, clientsA[1]!.participantId));
    const res = await app.inject({
      method: "POST",
      url: "/api/reports/export",
      payload: { subject: "clients", columns: ["client_ref", "city", "payer", "stays"] },
      headers: { cookie: reporterA.cookie! },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.headers["content-disposition"]).toContain("clients-report.csv");
    const lines = res.body.split("\r\n");
    expect(lines[0]).toBe("Client reference,City,Health plan,Stays");
    expect(lines).toHaveLength(3);
    expect(res.body).toContain(`"'=HYPERLINK(""x"")",Kaiser,1`);

    const logged = await db.select().from(auditLog).where(and(eq(auditLog.actorUserId, workerA.id), eq(auditLog.action, "reports.exported")));
    expect(logged.some((l) => l.detail?.endsWith("2 rows"))).toBe(true);
  });

  it("writes Yes and No, and the columns of an empty report", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/reports/export",
      payload: { subject: "stays", columns: ["client_ref", "readmission"], from: "2001-01-01", to: "2001-01-31" },
      headers: { cookie: reporterA.cookie! },
    });
    expect(res.body).toBe("Client reference,Readmission");
    const full = await app.inject({
      method: "POST",
      url: "/api/reports/export",
      payload: { subject: "stays", columns: ["readmission"] },
      headers: { cookie: reporterA.cookie! },
    });
    expect(full.body.split("\r\n").slice(1)).toEqual(["No", "No"]);
  });
});

describe("saved reports", () => {
  const definition = { subject: "contacts", groupBy: ["contact_result"] };

  it("saves, lists and runs as whoever runs it", async () => {
    const saved = await director.post("/api/saved-reports", { name: "Contacts by result", definition, shared: true });
    expect(saved.status).toBe(201);

    const listed = (await reporterA.get("/api/saved-reports")).body.reports;
    expect(listed.map((r: { id: string }) => r.id)).toContain(saved.body.id);

    // The director's shared report, run by worker A, is worker A's caseload.
    const run = await reporterA.post(`/api/saved-reports/${saved.body.id}/run`);
    expect(run.status).toBe(200);
    expect(run.body.rows).toEqual([
      { contact_result: "Contact made", count: 3, clients: 2 },
      { contact_result: "No contact", count: 1, clients: 1 },
    ]);

    // Shared means runnable, not editable.
    expect((await reporterA.patch(`/api/saved-reports/${saved.body.id}`, { name: "Mine now" })).status).toBe(403);
    expect((await reporterA.post(`/api/saved-reports/${saved.body.id}/retire`)).status).toBe(403);
  });

  it("keeps a private report private: a 404 to anyone else", async () => {
    const mine = await reporterA.post("/api/saved-reports", { name: "My list", definition });
    expect(mine.status).toBe(201);
    expect((await director.post(`/api/saved-reports/${mine.body.id}/run`)).status).toBe(404);
    expect((await director.get("/api/saved-reports")).body.reports.map((r: { id: string }) => r.id)).not.toContain(mine.body.id);
  });

  it("needs reports.share to share and reports.identified to save names", async () => {
    expect((await reporterA.post("/api/saved-reports", { name: "Shared", definition, shared: true })).status).toBe(403);
    expect(
      (await reporterA.post("/api/saved-reports", { name: "Names", definition: { subject: "clients", columns: ["last_name"], identified: true } })).status,
    ).toBe(403);
    const mine = await reporterA.post("/api/saved-reports", { name: "Later shared", definition });
    expect((await reporterA.patch(`/api/saved-reports/${mine.body.id}`, { shared: true })).status).toBe(403);
    expect((await reporterA.patch(`/api/saved-reports/${mine.body.id}`, { name: "Renamed" })).status).toBe(200);
  });

  it("re-checks names when someone without them runs a shared report that has them", async () => {
    const named = await director.post("/api/saved-reports", {
      name: "Names",
      definition: { subject: "clients", columns: ["last_name"], identified: true },
      shared: true,
    });
    expect((await reporterA.post(`/api/saved-reports/${named.body.id}/run`)).status).toBe(403);
  });

  it("retires rather than deletes", async () => {
    const r = await director.post("/api/saved-reports", { name: "Old", definition });
    expect((await director.post(`/api/saved-reports/${r.body.id}/retire`)).status).toBe(200);
    expect((await director.get("/api/saved-reports")).body.reports.map((x: { id: string }) => x.id)).not.toContain(r.body.id);
    expect((await director.post(`/api/saved-reports/${r.body.id}/run`)).status).toBe(404);
    const [row] = await db.select().from(savedReports).where(eq(savedReports.id, r.body.id));
    expect(row!.retiredById).toBe(directorId);
  });
});

describe("interim housing (the bed board)", () => {
  it("reports stays, reviews and follow-up calls as the board derives them, behind housing.beds.view", async () => {
    const admin = await signIn(app, (await staff(db, "system_administrator")).email);
    const outcome = await admin.post("/api/admin/config/lists/housing_exit_outcomes/items", {
      label: `Permanent ${Date.now()}`,
      exitCounts: ["positive_housing"],
    });
    expect(outcome.status, JSON.stringify(outcome.body)).toBe(201);
    const houseName = `Report house ${Date.now()}`;
    const site = await director.post("/api/housing/sites", { name: houseName });
    await director.post("/api/housing/rooms", { siteId: site.body.id, name: "1", bedLabels: ["A"], monthlyRent: "450.00" });
    const bedId = (await director.get(`/api/housing/sites/${site.body.id}/setup`)).body.rooms[0].beds[0].id;
    const resident = await admit(db, { workerId: workerA.id, actorId: directorId, startDate: isoDaysAgo(300) });
    const placed = await director.post("/api/housing/placements", { bedId, participantId: resident.participantId, entryDate: isoDaysAgo(200) });
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const exited = await director.post(`/api/housing/placements/${placed.body.id}/exit`, { exitDate: isoDaysAgo(40), exitOutcomeId: outcome.body.id });
    expect(exited.status, JSON.stringify(exited.body)).toBe(200);
    await director.post(`/api/housing/placements/${placed.body.id}/reviews`, { dayOffset: 90, completedOn: isoDaysAgo(110), note: "Fine." });

    const house = { column: "house", op: "eq", value: houseName };
    const stays = await director.post("/api/reports/run", { subject: "bed_stays", columns: ["bed", "nights", "in_bed_now", "exit_positive_housing", "exit_institution", "enrolled_in_education"], filters: [house] });
    expect(stays.status, JSON.stringify(stays.body)).toBe(200);
    expect(stays.body.rows).toEqual([{ bed: "A", nights: 160, in_bed_now: false, exit_positive_housing: true, exit_institution: false, enrolled_in_education: null }]);

    const reviews = await director.post("/api/reports/run", { subject: "bed_reviews", columns: ["review", "status"], filters: [house] });
    expect(reviews.body.rows).toEqual(
      expect.arrayContaining([
        { review: "90-day review", status: "Done" },
        // Due 20 days ago, but they left 40 days ago: not overdue work.
        { review: "6-month review", status: "Left before due" },
      ]),
    );

    // 40 days out: the 30-day call is overdue, 60 and 90 are still to
    // come, and nobody has said whether they're housed.
    const calls = await director.post("/api/reports/run", { subject: "bed_follow_ups", columns: ["call", "status", "still_housed"], filters: [house] });
    expect(calls.body.rows.map((r: { call: string; status: string; still_housed: unknown }) => [r.call, r.status, r.still_housed]).sort()).toEqual([
      ["30-day call", "Overdue", null],
      ["60-day call", "Upcoming", null],
      ["90-day call", "Upcoming", null],
    ]);

    const noBoard = await signIn(app, (await staffWith(db, ["participants.read.all", "reports.run"])).email);
    expect((await noBoard.post("/api/reports/run", { subject: "bed_stays", columns: ["bed"] })).status).toBe(403);
  });
});
