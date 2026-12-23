import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { secondaryAssignments } from "@nmbm/db";
import { eq } from "drizzle-orm";
import { startApp, signIn, type Client } from "./support/app.js";
import { caseManagersOn, worksCase, type CaseManagers } from "@nmbm/shared";
import { staff, staffWith, admit, unique, isoDaysAgo } from "./support/fixtures.js";

let app: FastifyInstance;
let db: Db;
let manager: Client;
let managerId: string;
let admin: Client;
let director: Client;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const pm = await staff(db, "program_manager");
  managerId = pm.id;
  manager = await signIn(app, pm.email);
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  director = await signIn(app, (await staff(db, "clinical_director")).email);
});
afterAll(async () => app?.close());

const ids = (res: { body: { id: string }[] }) => res.body.map((r) => r.id);
const share = (participantId: string, workerId: string | null) =>
  manager.put(`/api/participants/${participantId}/secondary-assignment`, { workerId });

async function sharedCase() {
  const primary = await staff(db, "community_health_worker", unique("Primary "));
  const secondary = await staff(db, "community_health_worker", unique("Second "));
  const ids0 = await admit(db, { workerId: primary.id, actorId: managerId });
  expect((await share(ids0.participantId, secondary.id)).status).toBe(200);
  return { primary, secondary, ...ids0 };
}

describe("a secondary case manager works the case", () => {
  it("puts the client on their caseload, to see and to write", async () => {
    const { primary, secondary, participantId, episodeId, templateId } = await sharedCase();
    const as = await signIn(app, secondary.email);

    const list = await as.get("/api/participants");
    expect(ids(list)).toContain(participantId);
    // Once, not twice: the list joins both kinds of assignment.
    expect(ids(list).filter((id) => id === participantId)).toHaveLength(1);
    const row = list.body.find((r: { id: string }) => r.id === participantId);
    expect(row.secondaryWorkerId).toBe(secondary.id);
    expect(row.workerId).toBe(primary.id);

    const record = await as.get(`/api/participants/${participantId}`);
    expect(record.status).toBe(200);
    expect(record.body.canWrite).toBe(true);
    expect(record.body.secondaryWorkerName).toBe(secondary.displayName);

    const note = await as.post("/api/notes", { participantId, episodeId, templateId, contactResult: "contacted", body: "visited" });
    expect(note.status).toBe(201);
  });

  it("leaves the case manager's own view as it was", async () => {
    const { primary, participantId } = await sharedCase();
    const list = await (await signIn(app, primary.email)).get("/api/participants");
    expect(ids(list).filter((id) => id === participantId)).toHaveLength(1);
  });

  it("gives nothing once taken off, and keeps the row", async () => {
    const { secondary, participantId } = await sharedCase();
    expect((await share(participantId, null)).status).toBe(200);
    const as = await signIn(app, secondary.email);
    expect((await as.get(`/api/participants/${participantId}`)).status).toBe(404);
    expect(ids(await as.get("/api/participants"))).not.toContain(participantId);

    const rows = await db.select().from(secondaryAssignments).where(eq(secondaryAssignments.participantId, participantId));
    expect(rows).toHaveLength(1);
    expect(rows[0].endedAt).not.toBeNull();
    expect(rows[0].endedById).toBe(managerId);
  });

  it("replaces one secondary with another, ending the first", async () => {
    const { secondary, participantId } = await sharedCase();
    const next = await staff(db, "community_health_worker");
    expect((await share(participantId, next.id)).status).toBe(200);
    expect((await (await signIn(app, secondary.email)).get(`/api/participants/${participantId}`)).status).toBe(404);
    expect((await (await signIn(app, next.email)).get(`/api/participants/${participantId}`)).status).toBe(200);
  });

  it("can be named at intake", async () => {
    const primary = await staff(db, "community_health_worker");
    const secondary = await staff(db, "community_health_worker");
    const intake = await signIn(app, (await staff(db, "intake_specialist")).email);
    const res = await intake.post("/api/participants/intake", {
      firstName: unique("F"),
      lastName: unique("L"),
      dateOfBirth: "1975-03-03",
      assignedWorkerId: primary.id,
      secondaryWorkerId: secondary.id,
      startDate: isoDaysAgo(0),
    });
    expect(res.status).toBe(201);
    const record = await (await signIn(app, secondary.email)).get(`/api/participants/${res.body.participant.id}`);
    expect(record.status).toBe(200);
    expect(record.body.secondaryWorkerId).toBe(secondary.id);
  });
});

describe("who can be a secondary case manager", () => {
  it("refuses the case manager themselves, at intake and after", async () => {
    const primary = await staff(db, "community_health_worker");
    const { participantId } = await admit(db, { workerId: primary.id, actorId: managerId });
    expect((await share(participantId, primary.id)).status).toBe(409);

    const intake = await signIn(app, (await staff(db, "intake_specialist")).email);
    const res = await intake.post("/api/participants/intake", {
      firstName: unique("F"),
      lastName: unique("L"),
      dateOfBirth: "1975-03-03",
      assignedWorkerId: primary.id,
      secondaryWorkerId: primary.id,
      startDate: isoDaysAgo(0),
    });
    expect(res.status).toBe(400);
  });

  it("refuses somebody who can't work a caseload", async () => {
    const primary = await staff(db, "community_health_worker");
    const qa = await staff(db, "quality_assurance_coordinator", "Quinn QA");
    const { participantId } = await admit(db, { workerId: primary.id, actorId: managerId });
    const res = await share(participantId, qa.id);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Quinn QA can't take a caseload/);
  });

  it("refuses a closed record", async () => {
    const { participantId, episodeId } = await sharedCase();
    expect((await director.post(`/api/episodes/${episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    expect((await share(participantId, (await staff(db, "community_health_worker")).id)).status).toBe(409);
  });

  it("needs the permission to assign, and sight of the record", async () => {
    const { participantId, primary } = await sharedCase();
    // The case manager can't pick their own helper: assigning is a supervisor's.
    const asPrimary = await signIn(app, primary.email);
    const other = await staff(db, "community_health_worker");
    const res = await asPrimary.put(`/api/participants/${participantId}/secondary-assignment`, { workerId: other.id });
    expect(res.status).toBe(403);
  });

  it("allows one open secondary per client, in the database itself", async () => {
    const { participantId } = await sharedCase();
    const other = await staff(db, "community_health_worker");
    await expect(
      db.insert(secondaryAssignments).values({ participantId, workerId: other.id, assignedById: managerId }),
    ).rejects.toThrow(/secondary_assignments_one_open/);
  });
});

describe("the Clients list's case managers", () => {
  type Row = CaseManagers & { id: string };
  const rowOf = (list: { body: Row[] }, id: string) => list.body.find((r) => r.id === id)!;

  it("names both, and choosing either finds the client", async () => {
    const { primary, secondary, participantId } = await sharedCase();
    const other = await staff(db, "community_health_worker", unique("Other "));
    const elsewhere = await admit(db, { workerId: other.id, actorId: managerId });
    const list = await manager.get("/api/participants");
    const row = rowOf(list, participantId);
    expect(row.workerName).toBe(primary.displayName);
    expect(row.secondaryWorkerName).toBe(secondary.displayName);

    const chosen = (workerId: string) => (list.body as Row[]).filter((r) => worksCase(r, workerId)).map((r) => r.id);
    expect(chosen(primary.id)).toEqual([participantId]);
    expect(chosen(secondary.id)).toEqual([participantId]);
    expect(chosen(other.id)).toEqual([elsewhere.participantId]);
  });

  it("offers each person once, by name, and nobody without a client on the list", () => {
    const row = (workerId: string | null, workerName: string | null, secondaryWorkerId?: string, secondaryWorkerName?: string) => ({
      workerId,
      workerName,
      secondaryWorkerId,
      secondaryWorkerName,
    });
    expect(caseManagersOn([row("2", "Tasha"), row("1", "Luis", "2", "Tasha"), row("2", "Tasha", "3", "Ann"), row(null, null)])).toEqual([
      { id: "3", name: "Ann" },
      { id: "1", name: "Luis" },
      { id: "2", name: "Tasha" },
    ]);
  });

  it("names the last case manager on a closed record, not an earlier one, once", async () => {
    const first = await staff(db, "community_health_worker", unique("First "));
    const last = await staff(db, "community_health_worker", unique("Last "));
    const { participantId, episodeId } = await admit(db, { workerId: first.id, actorId: managerId });
    expect((await manager.post(`/api/participants/${participantId}/assignment`, { workerId: last.id })).status).toBe(200);
    expect((await director.post(`/api/episodes/${episodeId}/close`, { closureReason: "completed" })).status).toBe(200);

    const list = await director.get("/api/participants?status=closed");
    expect(ids(list).filter((id) => id === participantId)).toHaveLength(1);
    expect(rowOf(list, participantId)).toMatchObject({ workerId: last.id, workerName: last.displayName });
  });
});

describe("a secondary through the life of the case", () => {
  it("is promoted, not doubled, when the case is handed to them", async () => {
    const { secondary, participantId } = await sharedCase();
    expect((await manager.post(`/api/participants/${participantId}/assignment`, { workerId: secondary.id })).status).toBe(200);
    const record = await manager.get(`/api/participants/${participantId}`);
    expect(record.body.workerId).toBe(secondary.id);
    expect(record.body.secondaryWorkerId).toBeNull();
  });

  it("comes off with the case when it closes, with no closed-record window", async () => {
    const { primary, secondary, participantId, episodeId } = await sharedCase();
    expect((await director.post(`/api/episodes/${episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    const [row] = await db.select().from(secondaryAssignments).where(eq(secondaryAssignments.participantId, participantId));
    expect(row.endedAt).not.toBeNull();

    // The window is the last case manager's, and the secondary wasn't one.
    const asSecondary = await signIn(app, secondary.email);
    expect((await asSecondary.get(`/api/participants/${participantId}`)).status).toBe(404);
    expect(ids(await asSecondary.get("/api/participants?status=closed"))).not.toContain(participantId);
    expect((await (await signIn(app, primary.email)).get(`/api/participants/${participantId}`)).status).toBe(200);
  });

  it("blocks deactivating somebody who is still a secondary, naming the client", async () => {
    const { secondary, participantId } = await sharedCase();
    const res = await admin.post(`/api/admin/users/${secondary.id}/deactivate`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/secondary case manager on 1 case/);
    await share(participantId, null);
    expect((await admin.post(`/api/admin/users/${secondary.id}/deactivate`)).status).toBe(200);
  });

  it("is audited when added and taken off", async () => {
    const { secondary, participantId } = await sharedCase();
    await share(participantId, null);
    const audit = (await admin.get("/api/admin/audit?limit=50")).body as {
      action: string;
      entityId: string;
      detail: string;
    }[];
    const mine = audit.filter((a) => a.entityId === participantId).map((a) => a.action);
    expect(mine).toEqual(expect.arrayContaining(["participant.secondary_assigned", "participant.secondary_removed"]));
    const added = audit.find((a) => a.entityId === participantId && a.action === "participant.secondary_assigned");
    expect(added?.detail).toContain(secondary.displayName);
  });

  it("is in the whole-record export", async () => {
    const { secondary, participantId } = await sharedCase();
    const exporter = await signIn(app, (await staffWith(db, ["records.export", "participants.read.all"])).email);
    const res = await exporter.post(`/api/participants/${participantId}/record-export`, { purpose: "participant_request" });
    expect(res.status).toBe(200);
    expect(res.body.secondaryCaseManagers.map((c: { name: string }) => c.name)).toEqual([secondary.displayName]);
  });
});
