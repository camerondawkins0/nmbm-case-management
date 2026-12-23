import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import { auditLog, noteRevisions, noteTemplates, roles, userRoles } from "@nmbm/db";
import { NOTE_CORE_FIELDS } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, isoDaysAgo, unique } from "./support/fixtures.js";

// Cameron, 2026-12-22, from the feedback queue: a note logged as reached
// couldn't be changed to not reached, so every part of a submitted note
// can now be edited by its author, whatever its review says; and the
// plain note, written from no template, is retired. What an edit does to
// a note's billing is in billing.test.ts.

let app: FastifyInstance;
let db: Db;
let admin: Client;
let chw: Client;
let manager: Client;
let director: Client;
let chwId: string;
let directorId: string;
let adminId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const a = await staff(db, "system_administrator");
  adminId = a.id;
  admin = await signIn(app, a.email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  manager = await signIn(app, (await staff(db, "program_manager")).email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
});
afterAll(async () => app?.close());

const service = async (label = unique("Service ")) =>
  (await admin.post("/api/admin/config/lists/note_services/items", { label })).body as { id: string; label: string };
const template = async (body: Record<string, unknown>) => {
  const res = await admin.post("/api/admin/note-templates", { name: unique("Template "), ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; name: string; draftVersionId: string };
};

async function written(extra: Record<string, unknown> = {}) {
  const ids = await admit(db, { workerId: chwId, actorId: directorId });
  const res = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Home visit.", ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { ...ids, noteId: res.body.note.id as string };
}
const page = async (noteId: string, as: Client = chw) => (await as.get(`/api/notes/${noteId}`)).body;
const lastAudit = async (noteId: string) =>
  (
    await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, noteId), eq(auditLog.action, "note.revised")))
      .orderBy(desc(auditLog.createdAt))
  )[0];

const soap = {
  sessionType: "individual",
  startTime: "10:00",
  endTime: "10:50",
  dangerTo: ["none"],
  sections: { subjective: "On edge.", objective: "Good eye contact.", assessment: "Anxiety persists.", plan: "Sleep routine." },
};

describe("a submitted note is edited by its author, every part of it", () => {
  it("changes reached to not reached, and the no-contact run follows", async () => {
    const { participantId, noteId } = await written();
    const run = async () => (await chw.get(`/api/participants/${participantId}`)).body.consecutiveNoContacts;
    expect(await run()).toBe(0);
    const res = await chw.patch(`/api/notes/${noteId}`, { contactResult: "no_contact" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // What wasn't sent stays.
    expect(res.body).toMatchObject({ contactResult: "no_contact", body: "Home visit.", status: "pending_review", changed: true });
    expect(await run()).toBe(1);
    await chw.patch(`/api/notes/${noteId}`, { contactResult: "contacted" });
    expect(await run()).toBe(0);
  });

  it("changes the day, the service, the text and the template together", async () => {
    const [before, after, other] = [await service(), await service(), await template({ body: "Other text" })];
    const { noteId } = await written({ serviceId: before.id });
    const res = await chw.patch(`/api/notes/${noteId}`, {
      serviceDate: isoDaysAgo(3),
      serviceId: after.id,
      templateId: other.id,
      body: "Phone call.",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await page(noteId)).toMatchObject({
      serviceDate: isoDaysAgo(3),
      serviceName: after.label,
      templateName: other.name,
      body: "Phone call.",
    });
    expect((await lastAudit(noteId))!.detail).toBe(
      `Date of service ${isoDaysAgo(0)} → ${isoDaysAgo(3)}. Service changed. Template changed. Text changed`,
    );
  });

  it("keeps a service since retired, but takes no other retired one, nor a day in the future", async () => {
    const [kept, gone] = [await service(), await service()];
    const { noteId } = await written({ serviceId: kept.id });
    for (const s of [kept, gone]) await admin.post(`/api/admin/config/items/${s.id}/retire`);
    expect((await chw.patch(`/api/notes/${noteId}`, { serviceId: kept.id, body: "Reworded." })).status).toBe(200);
    expect((await chw.patch(`/api/notes/${noteId}`, { serviceId: gone.id })).status).toBe(422);
    expect((await chw.patch(`/api/notes/${noteId}`, { serviceDate: "2999-01-01" })).status).toBe(422);
    expect(await page(noteId)).toMatchObject({ serviceId: kept.id, body: "Reworded." });
  });

  it("isn't anybody else's to edit", async () => {
    const { noteId } = await written();
    expect((await director.patch(`/api/notes/${noteId}`, { contactResult: "no_contact" })).status).toBe(409);
    expect((await page(noteId)).contactResult).toBe("contacted");
  });
});

describe("what a note said before is kept", () => {
  it("whole, latest first, with who changed it", async () => {
    const { noteId } = await written({ body: "First." });
    await chw.patch(`/api/notes/${noteId}`, { body: "Second." });
    await chw.patch(`/api/notes/${noteId}`, { body: "Third.", contactResult: "no_contact" });
    const { earlierVersions, authorName, body } = await page(noteId);
    expect(body).toBe("Third.");
    expect(earlierVersions).toMatchObject([
      { body: "Second.", contactResult: "contacted", status: "pending_review", replacedByName: authorName },
      { body: "First.", contactResult: "contacted" },
    ]);
  });

  it("and saving with nothing changed keeps nothing, and leaves an approval alone", async () => {
    const { noteId } = await written();
    await manager.post(`/api/notes/${noteId}/approve`);
    const res = await chw.patch(`/api/notes/${noteId}`, { body: "Home visit.", contactResult: "contacted" });
    expect(res.body).toMatchObject({ status: "approved", changed: false });
    expect((await page(noteId)).earlierVersions).toEqual([]);
  });
});

describe("editing and review", () => {
  it("sends an approved note back for review, and keeps the version that was approved", async () => {
    const { noteId } = await written();
    await manager.post(`/api/notes/${noteId}/approve`);
    const res = await chw.patch(`/api/notes/${noteId}`, { body: "Home visit, corrected." });
    expect(res.body).toMatchObject({ status: "pending_review", approvedAt: null, approvedById: null });
    const queue = (await manager.get("/api/notes/awaiting-review")).body as { id: string; revision: number }[];
    expect(queue.find((n) => n.id === noteId)).toMatchObject({ revision: 1 });
    expect((await page(noteId)).earlierVersions).toMatchObject([{ body: "Home visit.", status: "approved" }]);
    expect((await page(noteId)).earlierVersions[0].approvedByName).toBeTruthy();
    expect((await lastAudit(noteId))!.detail).toBe("Text changed. Was approved");
  });

  it("stays approved for an author who signs off their own", async () => {
    const ids = await admit(db, { workerId: chwId, actorId: directorId });
    const lead = await signIn(app, (await staffWith(db, ["participants.read.all", "notes.write", "notes.approve"])).email);
    const { note } = (await lead.post("/api/notes", { ...ids, contactResult: "contacted", body: "Covered a visit." })).body;
    expect(note.status).toBe("approved");
    const res = await lead.patch(`/api/notes/${note.id}`, { contactResult: "no_contact" });
    expect(res.body).toMatchObject({ status: "approved", contactResult: "no_contact" });
    expect((await page(note.id, lead)).earlierVersions).toHaveLength(1);
  });

  it("refuses a decision about a version the author has since changed", async () => {
    const { noteId } = await written();
    const read = ((await manager.get("/api/notes/awaiting-review")).body as { id: string; revision: number }[]).find((n) => n.id === noteId)!;
    await chw.patch(`/api/notes/${noteId}`, { body: "Changed while open." });
    for (const [action, body] of [["approve", {}], ["return", { reviewNote: "More." }]] as const) {
      const res = await manager.post(`/api/notes/${noteId}/${action}`, { ...body, revision: read.revision });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/changed this note after you opened it/);
    }
    expect((await page(noteId)).status).toBe("pending_review");
    expect((await manager.post(`/api/notes/${noteId}/approve`, { revision: read.revision + 1 })).status).toBe(200);
  });
});

describe("editing clinical and built notes", () => {
  it("moves a clinical note to a missed contact only by moving it to another template", async () => {
    const form = await template({ form: "soap" });
    const { templateId, noteId } = await written({ templateId: form.id, clinical: soap });
    const refused = await chw.patch(`/api/notes/${noteId}`, { contactResult: "no_contact" });
    expect(refused.status).toBe(422);
    expect(refused.body.message).toMatch(/another template/);

    const res = await chw.patch(`/api/notes/${noteId}`, { contactResult: "no_contact", templateId, body: "They didn't come." });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ clinicalForm: null, clinicalContent: null, templateId, body: "They didn't come." });
    // The session as it was written is still there.
    const [kept] = await db.select().from(noteRevisions).where(eq(noteRevisions.noteId, noteId));
    expect(kept.clinicalContent).toMatchObject({ sections: soap.sections });
  });

  it("asks a built note's questions again for its new outcome, on its own version", async () => {
    const [minutes, went] = [crypto.randomUUID(), crypto.randomUUID()];
    const made = await template({ built: true });
    const onlyReached = { mode: "all", conditions: [{ questionId: NOTE_CORE_FIELDS.outcome, op: "eq", value: "contacted" }] };
    const items = [
      { stableId: minutes, kind: "question", questionType: "number", title: "Minutes", required: true },
      { stableId: went, kind: "question", questionType: "long_text", title: "How it went", required: true, showIf: onlyReached },
    ];
    await admin.put(`/api/admin/note-template-versions/${made.draftVersionId}/items`, { items });
    expect((await admin.post(`/api/admin/note-template-versions/${made.draftVersionId}/publish`)).status).toBe(200);
    const { noteId } = await written({ templateId: made.id, answers: { [minutes]: 20, [went]: "Well." } });
    // Its template retired, it is still edited on the version it's on.
    await admin.post(`/api/admin/note-templates/${made.id}/retire`);

    const missed = await chw.patch(`/api/notes/${noteId}`, { contactResult: "no_contact" });
    expect(missed.status, JSON.stringify(missed.body)).toBe(200);
    expect(missed.body.templateAnswers).toEqual({ [minutes]: 20 });
    expect(missed.body.body).not.toContain("How it went");
    // Reached again, what only a reached contact answers is asked for.
    expect((await chw.patch(`/api/notes/${noteId}`, { contactResult: "contacted" })).status).toBe(422);
  });

  it("won't take the goal off a note whose template names one", async () => {
    const { participantId, episodeId } = await admit(db, { workerId: chwId, actorId: directorId });
    const plan = (await chw.post("/api/care-plans", { participantId, episodeId, goals: "Housing." })).body;
    const goal = (await chw.post(`/api/care-plans/${plan.id}/goals`, { title: "Find a home" })).body;
    const t = await template({ body: "Goal work", goalRequired: true });
    const { note } = (
      await chw.post("/api/notes", { participantId, episodeId, contactResult: "contacted", body: "Toured.", templateId: t.id, goalId: goal.id })
    ).body;
    expect((await chw.patch(`/api/notes/${note.id}`, { goalId: null })).status).toBe(422);
    expect((await chw.patch(`/api/notes/${note.id}`, { body: "Toured two." })).body.goalId).toBe(goal.id);
  });
});

describe("the plain note is retired", () => {
  it("refuses a new note written from no template", async () => {
    const { templateId: _t, ...ids } = await admit(db, { workerId: chwId, actorId: directorId });
    for (const extra of [{}, { templateId: null }]) {
      const res = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Plain.", ...extra });
      expect(res.status).toBe(422);
      expect(res.body.message).toMatch(/Choose a template/);
    }
  });

  it("still lets one written before be edited, as text or moved to a template, but not back", async () => {
    const { templateId, noteId } = await written();
    const { notes } = await import("@nmbm/db");
    await db.update(notes).set({ templateId: null }).where(eq(notes.id, noteId));
    const res = await chw.patch(`/api/notes/${noteId}`, { templateId: null, contactResult: "no_contact", body: "No answer." });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ templateId: null, contactResult: "no_contact", body: "No answer." });
    expect((await chw.patch(`/api/notes/${noteId}`, { templateId, body: "No answer." })).body.templateId).toBe(templateId);
    expect((await chw.patch(`/api/notes/${noteId}`, { templateId: null, body: "No answer." })).status).toBe(422);
  });

  it("tells the administrator which roles are left without a template they need", async () => {
    const worker = await staffWith(db, ["participants.read.own", "notes.write"]);
    const [{ roleId }] = await db.select({ roleId: userRoles.roleId }).from(userRoles).where(eq(userRoles.userId, worker.id));
    const [other] = await db.select({ id: roles.id }).from(roles).where(eq(roles.code, "community_health_worker"));
    const gap = async () =>
      ((await admin.get("/api/admin/config")).body.templateGaps as { roleId: string; missing: string }[]).find((g) => g.roleId === roleId)?.missing;

    // Every template offered now, put away for the length of this test.
    const active = (await db.select({ id: noteTemplates.id }).from(noteTemplates).where(isNull(noteTemplates.retiredAt))).map((t) => t.id);
    const made: string[] = [];
    try {
      await db.update(noteTemplates).set({ retiredAt: new Date(), retiredById: adminId }).where(inArray(noteTemplates.id, active));
      expect(await gap()).toBe("any");
      // Neither another role's template, nor clinical staff's, nor an unpublished one helps.
      made.push((await template({ body: "x", roleIds: [other.id] })).id);
      made.push((await template({ body: "x", clinicalStaffOnly: true })).id);
      made.push((await template({ built: true })).id);
      expect(await gap()).toBe("any");
      made.push((await template({ form: "dap" })).id);
      expect(await gap()).toBe("missed_contact");
      made.push((await template({ body: "x", roleIds: [roleId] })).id);
      expect(await gap()).toBeUndefined();
    } finally {
      if (made.length) await db.update(noteTemplates).set({ retiredAt: new Date(), retiredById: adminId }).where(inArray(noteTemplates.id, made));
      await db.update(noteTemplates).set({ retiredAt: null, retiredById: null }).where(inArray(noteTemplates.id, active));
    }
  });
});
