import { describe, it, expect, beforeAll, afterAll, inject } from "vitest";
import type { FastifyInstance } from "fastify";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDb, closeDb, participants, auditLog, type Db } from "@nmbm/db";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { and, eq, sql } from "drizzle-orm";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique, isoDaysAgo } from "./support/fixtures.js";

// The client ID (NMBM-0001, assigned by the database when the record is
// made, permanent) and the External ID staff type in: how they're
// assigned, numbered for the clients already in production, shown,
// searched, edited, reported and exported.

let app: FastifyInstance;
let db: Db;
let director: Client;
let directorId: string;
let intake: Client;
let chw: Client;
let chwId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  intake = await signIn(app, (await staff(db, "intake_specialist")).email);
  const worker = await staff(db, "community_health_worker");
  chwId = worker.id;
  chw = await signIn(app, worker.email);
});
afterAll(async () => app?.close());

const CLIENT_ID = /^NMBM-\d{4,}$/;
const numberOf = (clientId: string) => Number(clientId.slice("NMBM-".length));

const admission = (extra: Record<string, unknown> = {}) => ({
  firstName: unique("F"),
  lastName: unique("L"),
  dateOfBirth: "1975-07-07",
  assignedWorkerId: chwId,
  startDate: isoDaysAgo(1),
  ...extra,
});

async function clientIdOf(participantId: string) {
  const [row] = await db
    .select({ clientId: participants.clientId, clientNumber: participants.clientNumber })
    .from(participants)
    .where(eq(participants.id, participantId));
  return row!;
}

describe("a client ID is assigned when the record is made", () => {
  it("comes back from intake as NMBM- and four digits, and is on the record and the list", async () => {
    const res = await intake.post("/api/participants/intake", admission());
    expect(res.status).toBe(201);
    const { id, clientId } = res.body.participant;
    expect(clientId).toMatch(CLIENT_ID);
    const record = (await chw.get(`/api/participants/${id}`)).body;
    expect(record.clientId).toBe(clientId);
    const list = (await chw.get("/api/participants")).body as { id: string; clientId: string }[];
    expect(list.find((r) => r.id === id)?.clientId).toBe(clientId);
  });

  it("goes up by one for each new record, in the order they're made", async () => {
    const first = await admit(db, { workerId: chwId, actorId: directorId });
    const second = await admit(db, { workerId: chwId, actorId: directorId });
    const a = await clientIdOf(first.participantId);
    const b = await clientIdOf(second.participantId);
    expect(b.clientNumber).toBe(a.clientNumber + 1);
    expect(numberOf(b.clientId)).toBe(b.clientNumber);
  });

  it("never gives two records the same ID, even made at the same moment", async () => {
    const made = await Promise.all(
      Array.from({ length: 12 }, () => intake.post("/api/participants/intake", admission())),
    );
    expect(made.every((r) => r.status === 201)).toBe(true);
    const ids = made.map((r) => r.body.participant.clientId as string);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("isn't something a request can set", async () => {
    const res = await intake.post("/api/participants/intake", admission({ clientId: "NMBM-0001", clientNumber: 1 }));
    expect(res.status).toBe(201);
    expect(res.body.participant.clientId).not.toBe("NMBM-0001");
  });

  it("is refused as a duplicate by the database", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    const { clientNumber } = await clientIdOf(p.participantId);
    await expect(
      db.insert(participants).values({ clientNumber, firstName: "X", lastName: unique("Y"), dateOfBirth: "1990-01-01" }),
    ).rejects.toThrow(/participants_client_number/);
  });

  it("is permanent: the database refuses a change to it", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    const before = await clientIdOf(p.participantId);
    await expect(
      db.update(participants).set({ clientNumber: before.clientNumber + 1_000_000 }).where(eq(participants.id, p.participantId)),
    ).rejects.toThrow(/A client ID never changes/);
    // Changing anything else about the record leaves it alone.
    await director.patch(`/api/participants/${p.participantId}/details`, { city: "Gardena" });
    expect(await clientIdOf(p.participantId)).toEqual(before);
  });

  it("keeps four digits as a minimum, not a maximum: NMBM-10000 after NMBM-9999", async () => {
    // Far above anything the sequence reaches in a test run.
    const big = 7_000_000 + Math.floor(Math.random() * 1_000_000);
    const [row] = await db
      .insert(participants)
      .values({ clientNumber: big, firstName: "Big", lastName: unique("N"), dateOfBirth: "1990-01-01" })
      .returning({ clientId: participants.clientId });
    expect(row!.clientId).toBe(`NMBM-${big}`);
    const [small] = await db.execute<{ id: string }>(
      sql`select 'NMBM-' || lpad(n::text, greatest(4, length(n::text)), '0') as id from (values (7), (9999), (10000), (123456)) v(n)`,
    ).then((r) => [r.map((x) => x.id)]);
    expect(small).toEqual(["NMBM-0007", "NMBM-9999", "NMBM-10000", "NMBM-123456"]);
  });
});

describe("numbering the clients already in production", () => {
  // Production had live clients before this migration. Build a database
  // with every migration before it, put clients in out of order, then
  // apply the rest exactly as a deploy would.
  it("numbers existing clients from NMBM-0001 in the order their records were made, and carries on from there", async () => {
    const migrations = fileURLToPath(new URL("../../db/src/migrations", import.meta.url));
    const before = mkdtempSync(join(tmpdir(), "nmbm-migrations-"));
    cpSync(migrations, before, { recursive: true });
    const journalPath = join(before, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string; when: number }[] };
    const cut = journal.entries.find((e) => e.tag === "0035_client_ids")!.when;
    journal.entries = journal.entries.filter((e) => e.when < cut);
    writeFileSync(journalPath, JSON.stringify(journal));

    const url = new URL(inject("databaseUrl"));
    const name = `${url.pathname.slice(1)}_backfill`;
    const admin = createDb(url.toString());
    await admin.execute(sql.raw(`CREATE DATABASE "${name}"`));
    url.pathname = `/${name}`;
    const copy = createDb(url.toString());
    try {
      await migrate(copy, { migrationsFolder: before });
      // Inserted out of order; two made at the same moment.
      for (const [first, at] of [
        ["Third", "2026-12-09T10:00:00Z"],
        ["First", "2026-11-01T10:00:00Z"],
        ["Fourth", "2026-12-09T12:00:00Z"],
        ["Second", "2026-11-20T10:00:00Z"],
        ["Fifth", "2026-12-09T12:00:00Z"],
      ]) {
        await copy.execute(
          sql`insert into participants (first_name, last_name, date_of_birth, created_at) values (${first}, 'Live', '1980-01-01', ${at})`,
        );
      }

      await migrate(copy, { migrationsFolder: migrations });

      const rows = await copy.execute<{ first_name: string; client_id: string; external_id: string | null }>(
        sql`select first_name, client_id, external_id from participants order by client_number`,
      );
      expect(rows.map((r) => [r.client_id, r.first_name]).slice(0, 3)).toEqual([
        ["NMBM-0001", "First"],
        ["NMBM-0002", "Second"],
        ["NMBM-0003", "Third"],
      ]);
      expect(rows.slice(3).map((r) => r.client_id)).toEqual(["NMBM-0004", "NMBM-0005"]);
      expect(rows.every((r) => r.external_id === null)).toBe(true);

      // The next record made carries on after the last one numbered.
      const [next] = await copy.execute<{ client_id: string }>(
        sql`insert into participants (first_name, last_name, date_of_birth) values ('New', 'Live', '1990-01-01') returning client_id`,
      );
      expect(next!.client_id).toBe("NMBM-0006");
    } finally {
      await closeDb(copy);
      await admin.execute(sql.raw(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`));
      await closeDb(admin);
      rmSync(before, { recursive: true, force: true });
    }
  });
});

describe("the External ID", () => {
  it("is optional, taken at intake trimmed, and shown on the record and the list", async () => {
    const none = await intake.post("/api/participants/intake", admission());
    expect((await chw.get(`/api/participants/${none.body.participant.id}`)).body.details.externalId).toBeNull();

    const res = await intake.post("/api/participants/intake", admission({ externalId: "  LA-HMIS 88812 " }));
    expect(res.status).toBe(201);
    const id = res.body.participant.id;
    const record = (await chw.get(`/api/participants/${id}`)).body;
    expect(record.details.externalId).toBe("LA-HMIS 88812");
    expect(record.externalId).toBe("LA-HMIS 88812");
    const list = (await chw.get("/api/participants")).body as { id: string; externalId: string | null }[];
    expect(list.find((r) => r.id === id)?.externalId).toBe("LA-HMIS 88812");
  });

  it("is refused past 100 characters, saying which field", async () => {
    const res = await intake.post("/api/participants/intake", admission({ externalId: "x".repeat(101) }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain("externalId");
  });

  it("can be the same for two clients: two agencies can use the same number", async () => {
    const shared = unique("EXT");
    expect((await intake.post("/api/participants/intake", admission({ externalId: shared }))).status).toBe(201);
    expect((await intake.post("/api/participants/intake", admission({ externalId: shared }))).status).toBe(201);
  });

  it("is changed and cleared on the record by who can edit it, audited by name and never by value", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    const value = unique("CHG");
    const changed = await chw.patch(`/api/participants/${p.participantId}/details`, { externalId: value });
    expect(changed.status).toBe(200);
    expect(changed.body.externalId).toBe(value);
    const [line] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, p.participantId), eq(auditLog.action, "participant.details_updated")));
    expect(line!.detail).toBe("Changed: External ID");
    expect(line!.detail).not.toContain(value);

    const cleared = await chw.patch(`/api/participants/${p.participantId}/details`, { externalId: "" });
    expect(cleared.body.externalId).toBeNull();

    // Another worker's client answers as missing, as every write does.
    const stranger = await signIn(app, (await staff(db, "community_health_worker")).email);
    expect((await stranger.patch(`/api/participants/${p.participantId}/details`, { externalId: "X" })).status).toBe(404);
  });

  it("is in the whole-record export, with the client ID", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    await director.patch(`/api/participants/${p.participantId}/details`, { externalId: "EXP-1" });
    const res = await director.post(`/api/participants/${p.participantId}/record-export`, { purpose: "participant_request" });
    expect(res.status).toBe(200);
    expect(res.body.participant.clientId).toBe((await clientIdOf(p.participantId)).clientId);
    expect(res.body.participant.details.externalId).toBe("EXP-1");
  });
});

describe("finding a client by either ID", () => {
  const found = async (as: Client, q: string) =>
    ((await as.get(`/api/participants/search?q=${encodeURIComponent(q)}`)).body as { id: string; clientId: string }[]).map(
      (r) => r.id,
    );

  it("finds a client by their client ID however it's typed", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    const { clientId, clientNumber } = await clientIdOf(p.participantId);
    for (const q of [clientId, clientId.toLowerCase(), `NMBM ${clientNumber}`, String(clientNumber), clientId.slice(5)]) {
      expect(await found(director, q), q).toContain(p.participantId);
    }
    const res = await director.get(`/api/participants/search?q=${clientId}`);
    expect(res.body.find((r: { id: string }) => r.id === p.participantId).clientId).toBe(clientId);
  });

  it("takes a one-digit client ID, though a one-letter name is still too short", async () => {
    expect((await director.get("/api/participants/search?q=7")).status).toBe(200);
    expect((await director.get("/api/participants/search?q=a")).status).toBe(400);
  });

  it("finds a client by the start of their external ID, ignoring case, and treats % and _ as text", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    const ext = unique("Hmis-");
    await director.patch(`/api/participants/${p.participantId}/details`, { externalId: ext });
    expect(await found(director, ext.toUpperCase())).toContain(p.participantId);
    expect(await found(director, ext.slice(0, -2))).toContain(p.participantId);
    expect(await found(director, ext.slice(2))).not.toContain(p.participantId);
    expect(await found(director, "%%")).toEqual([]);
  });

  // A search mustn't be a way to learn who is on someone else's caseload.
  it("finds only clients the person searching could open", async () => {
    const theirs = await staff(db, "community_health_worker");
    const p = await admit(db, { workerId: theirs.id, actorId: directorId });
    const ext = unique("Scoped-");
    await director.patch(`/api/participants/${p.participantId}/details`, { externalId: ext });
    const { clientId } = await clientIdOf(p.participantId);
    expect(await found(chw, clientId)).not.toContain(p.participantId);
    expect(await found(chw, ext)).not.toContain(p.participantId);
    expect(await found(await signIn(app, theirs.email), clientId)).toContain(p.participantId);
  });
});

describe("in reports", () => {
  it("offers the client ID without names, and the External ID only with them", async () => {
    // Both may see the External ID itself; its own view permission is tested in restricted-details.
    const reporter = await staffWith(db, ["participants.read.all", "participants.external_id.view", "reports.run"]);
    const named = await staffWith(db, [
      "participants.read.all",
      "participants.external_id.view",
      "reports.run",
      "reports.identified",
    ]);
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    await director.patch(`/api/participants/${p.participantId}/details`, { externalId: "RPT-9" });
    const { clientId } = await clientIdOf(p.participantId);

    const plain = await signIn(app, reporter.email);
    const res = await plain.post("/api/reports/run", { subject: "clients", columns: ["client_id"] });
    expect(res.status).toBe(200);
    expect(res.body.rows.map((r: { client_id: string }) => r.client_id)).toContain(clientId);
    // Identifying: refused unless names are asked for, and then unless held.
    expect((await plain.post("/api/reports/run", { subject: "clients", columns: ["external_id"] })).status).toBe(400);
    expect(
      (await plain.post("/api/reports/run", { subject: "clients", columns: ["external_id"], identified: true })).status,
    ).toBe(403);

    const withNames = await signIn(app, named.email);
    const both = await withNames.post("/api/reports/run", {
      subject: "clients",
      columns: ["client_id", "external_id"],
      identified: true,
      filters: [{ column: "client_id", op: "eq", value: clientId }],
    });
    expect(both.status).toBe(200);
    expect(both.body.rows).toEqual([{ client_id: clientId, external_id: "RPT-9" }]);
  });

  it("starts every client subject with the client ID", async () => {
    const subjects = (await director.get("/api/reports/subjects")).body.subjects as {
      key: string;
      defaultColumns: string[];
      columns: { key: string }[];
    }[];
    const aboutClients = subjects.filter((s) => s.columns.some((c) => c.key === "client_id"));
    expect(aboutClients.length).toBeGreaterThan(10);
    for (const s of aboutClients) {
      expect(s.defaultColumns, s.key).toContain("client_id");
      expect(s.defaultColumns, s.key).not.toContain("client_ref");
    }
  });
});
