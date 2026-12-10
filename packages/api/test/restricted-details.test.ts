import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { auditLog, participants, type Db } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import { DEFAULT_ROLE_PERMISSIONS, ROLES, type Permission } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique, isoDaysAgo } from "./support/fixtures.js";

// The prior authorization number, and the two permissions that decide who
// sees it and the External ID (Cameron, 2026-12-10). Without one, that
// field is left out of everything the server sends, can't be searched by,
// and can't be written. Checked as several people over HTTP, since a rule
// like this is invisible from one signed-in session.

let app: FastifyInstance;
let db: Db;
let director: Client;
let directorId: string;
let chwId: string;
let chw: Client;
// Sees every client and keeps details current, but holds neither new
// permission: the person the rule is about.
let blind: Client;
// The same, holding both.
let sighted: Client;

const READ_AND_UPDATE: Permission[] = ["participants.read.all", "participants.update", "participants.write"];

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  const worker = await staff(db, "community_health_worker");
  chwId = worker.id;
  chw = await signIn(app, worker.email);
  blind = await signIn(app, (await staffWith(db, [...READ_AND_UPDATE, "reports.run", "reports.identified", "records.export"])).email);
  sighted = await signIn(
    app,
    (
      await staffWith(db, [
        ...READ_AND_UPDATE,
        "participants.external_id.view",
        "participants.prior_auth.view",
        "reports.run",
        "reports.identified",
        "records.export",
      ])
    ).email,
  );
});
afterAll(async () => app?.close());

async function clientWith(details: Record<string, unknown>) {
  const p = await admit(db, { workerId: chwId, actorId: directorId, startDate: isoDaysAgo(30) });
  const res = await director.patch(`/api/participants/${p.participantId}/details`, details);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return p;
}

describe("the prior authorization number", () => {
  it("is kept on the record, trimmed, optional, and audited by name only", async () => {
    const p = await clientWith({ priorAuthorizationNumber: "  PA-2026-0042  " });
    const record = (await director.get(`/api/participants/${p.participantId}`)).body;
    expect(record.details.priorAuthorizationNumber).toBe("PA-2026-0042");

    const [line] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, p.participantId), eq(auditLog.action, "participant.details_updated")));
    expect(line!.detail).toBe("Changed: Prior authorization number");
    expect(JSON.stringify(line)).not.toContain("PA-2026-0042");

    // A cleared box clears it.
    expect((await director.patch(`/api/participants/${p.participantId}/details`, { priorAuthorizationNumber: "" })).body.priorAuthorizationNumber).toBeNull();
  });

  it("is refused over 100 characters, by the schema and by the database", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    expect((await director.patch(`/api/participants/${p.participantId}/details`, { priorAuthorizationNumber: "x".repeat(101) })).status).toBe(400);
    await expect(
      db.update(participants).set({ priorAuthorizationNumber: "x".repeat(101) }).where(eq(participants.id, p.participantId)),
    ).rejects.toThrow();
  });

  it("can be given at intake", async () => {
    const res = await director.post("/api/participants/intake", {
      firstName: unique("F"),
      lastName: unique("L"),
      dateOfBirth: "1980-02-02",
      assignedWorkerId: chwId,
      startDate: isoDaysAgo(1),
      priorAuthorizationNumber: "AUTH-1",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const record = (await director.get(`/api/participants/${res.body.participant.id}`)).body;
    expect(record.details.priorAuthorizationNumber).toBe("AUTH-1");
  });
});

describe("who holds the two permissions to start with", () => {
  const SEES = ["participants.read.own", "participants.read.all", "participants.read.closed"];

  it("every built-in role that sees clients sees External IDs, so nothing changes until NMBM change it", () => {
    for (const role of ROLES) {
      const held = DEFAULT_ROLE_PERMISSIONS[role];
      if (held.some((p) => SEES.includes(p))) expect(held, role).toContain("participants.external_id.view");
    }
  });

  it("prior authorization numbers go to the people who work the case or bill for it", () => {
    for (const role of ["clinical_director", "billing_coordinator", "intake_specialist", "community_health_worker", "program_manager"] as const) {
      expect(DEFAULT_ROLE_PERMISSIONS[role], role).toContain("participants.prior_auth.view");
    }
    for (const role of ["apcc_acsw_intern", "quality_assurance_coordinator", "system_administrator", "health_education_prevention_specialist"] as const) {
      expect(DEFAULT_ROLE_PERMISSIONS[role], role).not.toContain("participants.prior_auth.view");
    }
  });

  it("a built-in case manager sees both on their own client", async () => {
    const p = await clientWith({ externalId: "EXT-CHW", priorAuthorizationNumber: "PA-CHW" });
    const record = (await chw.get(`/api/participants/${p.participantId}`)).body;
    expect(record.externalId).toBe("EXT-CHW");
    expect(record.details.externalId).toBe("EXT-CHW");
    expect(record.details.priorAuthorizationNumber).toBe("PA-CHW");
  });
});

describe("without the permission, the field is left out", () => {
  it("of the record: gone, not blank, and the rest of the details still there", async () => {
    const p = await clientWith({ externalId: "EXT-REC", priorAuthorizationNumber: "PA-REC", phone: "5625550134" });
    const hidden = (await blind.get(`/api/participants/${p.participantId}`)).body;
    expect(hidden).not.toHaveProperty("externalId");
    expect(hidden.details).not.toHaveProperty("externalId");
    expect(hidden.details).not.toHaveProperty("priorAuthorizationNumber");
    expect(hidden.details.phone).toBe("5625550134");
    expect(JSON.stringify(hidden)).not.toContain("EXT-REC");
    expect(JSON.stringify(hidden)).not.toContain("PA-REC");

    const shown = (await sighted.get(`/api/participants/${p.participantId}`)).body;
    expect(shown.externalId).toBe("EXT-REC");
    expect(shown.details.priorAuthorizationNumber).toBe("PA-REC");
  });

  it("each permission on its own: one without the other shows only that one", async () => {
    const p = await clientWith({ externalId: "EXT-ONE", priorAuthorizationNumber: "PA-ONE" });
    const idOnly = await signIn(app, (await staffWith(db, ["participants.read.all", "participants.external_id.view"])).email);
    const authOnly = await signIn(app, (await staffWith(db, ["participants.read.all", "participants.prior_auth.view"])).email);
    const a = (await idOnly.get(`/api/participants/${p.participantId}`)).body.details;
    expect(a.externalId).toBe("EXT-ONE");
    expect(a).not.toHaveProperty("priorAuthorizationNumber");
    const b = (await authOnly.get(`/api/participants/${p.participantId}`)).body.details;
    expect(b).not.toHaveProperty("externalId");
    expect(b.priorAuthorizationNumber).toBe("PA-ONE");
  });

  it("of the active and closed client lists", async () => {
    const p = await clientWith({ externalId: "EXT-LIST" });
    const list = (await blind.get("/api/participants")).body as Record<string, unknown>[];
    const row = list.find((r) => r.id === p.participantId)!;
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty("externalId");
    expect(((await sighted.get("/api/participants")).body as Record<string, unknown>[]).find((r) => r.id === p.participantId)!.externalId).toBe("EXT-LIST");

    const closed = await clientWith({ externalId: "EXT-CLOSED" });
    const res = await director.post(`/api/episodes/${closed.episodeId}/close`, { closureReason: "completed" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const closedRows = (await blind.get("/api/participants?status=closed")).body as Record<string, unknown>[];
    const closedRow = closedRows.find((r) => r.id === closed.participantId)!;
    expect(closedRow).toBeDefined();
    expect(closedRow).not.toHaveProperty("externalId");
  });

  it("of search, and it can't be searched by: a match would tell them the number", async () => {
    const ext = unique("XQ").toUpperCase();
    const p = await clientWith({ externalId: ext });
    const found = (await sighted.get(`/api/participants/search?q=${ext}`)).body as { id: string; externalId?: string }[];
    expect(found.map((r) => r.id)).toContain(p.participantId);
    expect(found.find((r) => r.id === p.participantId)!.externalId).toBe(ext);
    const notFound = (await blind.get(`/api/participants/search?q=${ext}`)).body as { id: string }[];
    expect(notFound.map((r) => r.id)).not.toContain(p.participantId);

    // Found another way, by name, it still comes without the number.
    const [person] = await db.select({ lastName: participants.lastName }).from(participants).where(eq(participants.id, p.participantId));
    const byName = (await blind.get(`/api/participants/search?q=${person!.lastName}`)).body as Record<string, unknown>[];
    const hit = byName.find((r) => r.id === p.participantId)!;
    expect(hit).toBeDefined();
    expect(hit).not.toHaveProperty("externalId");
  });

  it("and it can't be written, cleared, or given at intake; other details still can", async () => {
    const p = await clientWith({ externalId: "EXT-KEEP", priorAuthorizationNumber: "PA-KEEP" });
    for (const body of [{ externalId: "NEW" }, { externalId: null }, { priorAuthorizationNumber: "NEW" }, { priorAuthorizationNumber: "" }]) {
      const res = await blind.patch(`/api/participants/${p.participantId}/details`, body);
      expect(res.status, JSON.stringify(body)).toBe(403);
    }
    const ok = await blind.patch(`/api/participants/${p.participantId}/details`, { city: "Gardena" });
    expect(ok.status).toBe(200);
    expect(ok.body).not.toHaveProperty("externalId");
    expect(ok.body).not.toHaveProperty("priorAuthorizationNumber");
    const [row] = await db.select().from(participants).where(eq(participants.id, p.participantId));
    expect(row!.externalId).toBe("EXT-KEEP");
    expect(row!.priorAuthorizationNumber).toBe("PA-KEEP");
    expect(row!.city).toBe("Gardena");

    const admission = (extra: Record<string, unknown>) => ({
      firstName: unique("F"),
      lastName: unique("L"),
      dateOfBirth: "1981-03-03",
      assignedWorkerId: chwId,
      startDate: isoDaysAgo(1),
      ...extra,
    });
    expect((await blind.post("/api/participants/intake", admission({ externalId: "EXT-NEW" }))).status).toBe(403);
    expect((await blind.post("/api/participants/intake", admission({ priorAuthorizationNumber: "PA-NEW" }))).status).toBe(403);
    // Blank boxes are no detail at all, so the form's empty fields admit.
    expect((await blind.post("/api/participants/intake", admission({ externalId: "", priorAuthorizationNumber: null }))).status).toBe(201);
  });

  it("of reports: not in the catalog, and refused as a column or a filter", async () => {
    const subjects = (await blind.get("/api/reports/subjects")).body.subjects as { key: string; columns: { key: string }[] }[];
    const clients = subjects.find((s) => s.key === "clients")!;
    expect(clients.columns.map((c) => c.key)).not.toContain("external_id");
    expect(clients.columns.map((c) => c.key)).not.toContain("prior_authorization_number");
    const theirs = (await sighted.get("/api/reports/subjects")).body.subjects as { key: string; columns: { key: string }[] }[];
    expect(theirs.find((s) => s.key === "clients")!.columns.map((c) => c.key)).toEqual(
      expect.arrayContaining(["external_id", "prior_authorization_number"]),
    );

    const p = await clientWith({ externalId: "EXT-RPT", priorAuthorizationNumber: "PA-RPT" });
    for (const column of ["external_id", "prior_authorization_number"]) {
      expect((await blind.post("/api/reports/run", { subject: "clients", identified: true, columns: ["client_id", column] })).status).toBe(403);
      expect(
        (await blind.post("/api/reports/run", { subject: "clients", identified: true, columns: ["client_id"], filters: [{ column, op: "not_empty" }] })).status,
      ).toBe(403);
      expect((await blind.post("/api/reports/run", { subject: "clients", identified: true, columns: [], groupBy: [column] })).status).toBe(403);
    }
    const run = await sighted.post("/api/reports/run", {
      subject: "clients",
      identified: true,
      columns: ["client_id", "external_id", "prior_authorization_number"],
      filters: [{ column: "prior_authorization_number", op: "eq", value: "PA-RPT" }],
    });
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    expect(run.body.rows).toHaveLength(1);
    const [{ clientId }] = await db.select({ clientId: participants.clientId }).from(participants).where(eq(participants.id, p.participantId));
    expect(run.body.rows[0]).toEqual({ client_id: clientId, external_id: "EXT-RPT", prior_authorization_number: "PA-RPT" });
  });

  it("of the whole-record export, which says it was left out", async () => {
    const p = await clientWith({ externalId: "EXT-EXP", priorAuthorizationNumber: "PA-EXP" });
    const body = { purpose: "participant_request" };
    const hidden = await blind.post(`/api/participants/${p.participantId}/record-export`, body);
    expect(hidden.status, JSON.stringify(hidden.body)).toBe(200);
    expect(hidden.body.participant.details).not.toHaveProperty("externalId");
    expect(hidden.body.participant.details).not.toHaveProperty("priorAuthorizationNumber");
    expect(JSON.stringify(hidden.body)).not.toContain("EXT-EXP");
    expect(hidden.body.omitted).toEqual(
      expect.arrayContaining([expect.stringContaining("External ID"), expect.stringContaining("Prior authorization number")]),
    );
    const shown = (await sighted.post(`/api/participants/${p.participantId}/record-export`, body)).body;
    expect(shown.participant.details.externalId).toBe("EXT-EXP");
    expect(shown.participant.details.priorAuthorizationNumber).toBe("PA-EXP");
  });

  it("of the housing service log, blanked so the columns don't move", async () => {
    const exporter = await signIn(app, (await staffWith(db, ["participants.read.all", "housing.export"])).email);
    const p = await clientWith({ externalId: "EXT-CSV", mediCalCin: "91234568Q" });
    const auth = await director.post(`/api/participants/${p.participantId}/cs-authorizations`, {
      service: "housing_transition_navigation",
      requestedDate: isoDaysAgo(20),
      plan: "kaiser",
    });
    expect(auth.status).toBe(201);
    const decided = await director.post(`/api/cs-authorizations/${auth.body.id}/decision`, {
      decision: "approved",
      decisionDate: isoDaysAgo(15),
      authorizationNumber: unique("ILS-"),
      startDate: isoDaysAgo(15),
      endDate: isoDaysAgo(-90),
      unitType: "fifteen_minutes",
      unitsAuthorized: 40,
    });
    expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    const logged = await chw.post(`/api/participants/${p.participantId}/housing-services`, {
      authorizationId: auth.body.id,
      serviceDate: isoDaysAgo(2),
      minutes: 30,
      activity: "housing_search",
      contactMethod: "in_person",
      note: "Looked at listings.",
    });
    expect(logged.status, JSON.stringify(logged.body)).toBe(201);

    const range = { from: isoDaysAgo(3), to: isoDaysAgo(0) };
    const res = await app.inject({ method: "POST", url: "/api/housing/service-export", payload: range, headers: { cookie: exporter.cookie! } });
    expect(res.statusCode).toBe(200);
    const [header, ...lines] = res.body.split("\r\n");
    expect(header).toContain(",External ID,");
    const row = lines.find((l) => l.includes("91234568Q"))!;
    expect(row).toContain(",91234568Q,,");
    expect(res.body).not.toContain("EXT-CSV");

    const theirs = await app.inject({ method: "POST", url: "/api/housing/service-export", payload: range, headers: { cookie: (await signIn(app, (await staffWith(db, ["participants.read.all", "housing.export", "participants.external_id.view"])).email)).cookie! } });
    expect(theirs.body).toContain(",91234568Q,EXT-CSV,");
  });
});
