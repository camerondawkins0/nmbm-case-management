import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import type { FormQuestionInput } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit } from "./support/fixtures.js";

// Clinical forms (migration 0045): what's filled in on a form marked
// clinical is read and worked on by clinical staff (notes.clinical_staff)
// only. Everyone else who can see the record sees that it was done.

let app: FastifyInstance;
let db: Db;
let director: Client; // clinical staff, builds forms, reads every record
let directorId: string;
let manager: Client; // builds forms, reads every record, not clinical staff
let intern: Client; // clinical staff, own caseload
let internId: string;
let chw: Client; // own caseload, not clinical staff
let chwId: string;
let otherChw: Client;
let qa: Client; // exports records, not clinical staff
let clinicalExporter: Client;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  manager = await signIn(app, (await staff(db, "program_manager")).email);
  const i = await staff(db, "apcc_acsw_intern");
  internId = i.id;
  intern = await signIn(app, i.email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
  qa = await signIn(app, (await staff(db, "quality_assurance_coordinator")).email);
  clinicalExporter = await signIn(
    app,
    (await staffWith(db, ["records.export", "participants.read.all", "notes.clinical_staff"])).email,
  );
});
afterAll(async () => app?.close());

const mood = randomUUID();
const questions: FormQuestionInput[] = [
  { stableId: mood, type: "long_text", prompt: "How has your mood been?", required: true, options: [] },
];

async function publishedForm(opts: { clinical?: boolean } = {}) {
  const form = await director.post("/api/assessment-forms", { name: `PHQ ${randomUUID().slice(0, 6)}`, ...opts });
  expect(form.status).toBe(201);
  expect((await director.put(`/api/assessment-versions/${form.body.draftVersionId}/questions`, { questions })).status).toBe(200);
  expect((await director.post(`/api/assessment-versions/${form.body.draftVersionId}/publish`)).status).toBe(200);
  return form.body.id as string;
}

async function filledIn(by: Client, participantId: string, formId: string) {
  const a = await by.post(`/api/participants/${participantId}/assessments`, { formId, mode: "with_staff" });
  expect(a.status).toBe(201);
  expect((await by.patch(`/api/assessments/${a.body.id}/answers`, { answers: { [mood]: "Low since the eviction" } })).status).toBe(200);
  expect((await by.post(`/api/assessments/${a.body.id}/complete`)).status).toBe(200);
  return a.body.id as string;
}

describe("marking a form clinical", () => {
  it("is set when the form is made, and shown in the list of forms", async () => {
    const formId = await publishedForm({ clinical: true });
    const listed = (await chw.get("/api/assessment-forms")).body.find((f: { id: string }) => f.id === formId);
    expect(listed.clinical).toBe(true);
    expect((await director.get(`/api/assessment-forms/${formId}`)).body.clinical).toBe(true);
  });

  it("can be done by any builder, but undone only by a builder who is clinical staff", async () => {
    const formId = await publishedForm();
    expect((await chw.put(`/api/assessment-forms/${formId}/clinical`, { clinical: true })).status).toBe(403);

    const marked = await manager.put(`/api/assessment-forms/${formId}/clinical`, { clinical: true });
    expect(marked.status).toBe(200);
    expect(marked.body.clinical).toBe(true);

    // A builder who can't read the answers could otherwise unmark the
    // form, read them, and mark it again.
    const refused = await manager.put(`/api/assessment-forms/${formId}/clinical`, { clinical: false });
    expect(refused.status).toBe(403);
    expect(refused.body.message).toMatch(/Only clinical staff/);
    expect((await director.get(`/api/assessment-forms/${formId}`)).body.clinical).toBe(true);

    expect((await director.put(`/api/assessment-forms/${formId}/clinical`, { clinical: false })).body.clinical).toBe(false);

    const trail = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, formId), eq(auditLog.entityType, "assessment_form")));
    const actions = trail.map((t) => t.action);
    expect(actions.filter((a) => a === "assessment_form.marked_clinical")).toHaveLength(1);
    expect(actions.filter((a) => a === "assessment_form.unmarked_clinical")).toHaveLength(1);
  });

  it("writes nothing when nothing changes, and refuses an unknown form or a missing value", async () => {
    const formId = await publishedForm({ clinical: true });
    expect((await manager.put(`/api/assessment-forms/${formId}/clinical`, { clinical: true })).status).toBe(200);
    const trail = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, formId), eq(auditLog.action, "assessment_form.marked_clinical")));
    expect(trail).toHaveLength(0);
    expect((await director.put(`/api/assessment-forms/${randomUUID()}/clinical`, { clinical: true })).status).toBe(404);
    expect((await director.put(`/api/assessment-forms/${formId}/clinical`, {})).status).toBe(400);
  });
});

describe("who reads what's filled in on one", () => {
  it("clinical staff read the answers; others who can see the record see only that it was done", async () => {
    const formId = await publishedForm({ clinical: true });
    const { participantId } = await admit(db, { workerId: internId, actorId: directorId });
    const id = await filledIn(intern, participantId, formId);

    expect((await director.get(`/api/assessments/${id}`)).body.answers[mood]).toBe("Low since the eviction");
    expect((await intern.get(`/api/assessments/${id}`)).status).toBe(200);

    const opened = await manager.get(`/api/assessments/${id}`);
    expect(opened.status).toBe(403);
    expect(JSON.stringify(opened.body)).not.toMatch(/eviction/);

    const row = (await manager.get(`/api/participants/${participantId}/assessments`)).body.find(
      (r: { id: string }) => r.id === id,
    );
    expect(row).toMatchObject({ status: "completed", clinical: true, restricted: true });
    expect(row.formName).toBeTruthy();
    expect(row.completedAt).toBeTruthy();
    const own = (await director.get(`/api/participants/${participantId}/assessments`)).body.find(
      (r: { id: string }) => r.id === id,
    );
    expect(own.restricted).toBe(false);
  });

  it("hides a void's reason from someone who isn't clinical staff", async () => {
    const formId = await publishedForm({ clinical: true });
    const { participantId } = await admit(db, { workerId: internId, actorId: directorId });
    const id = await filledIn(intern, participantId, formId);
    expect((await intern.post(`/api/assessments/${id}/void`, { reason: "Disclosed self-harm on the wrong client" })).status).toBe(200);

    const row = (await manager.get(`/api/participants/${participantId}/assessments`)).body.find(
      (r: { id: string }) => r.id === id,
    );
    expect(row.status).toBe("voided");
    expect(row.voidReason).toBeNull();
    const seen = (await director.get(`/api/participants/${participantId}/assessments`)).body.find(
      (r: { id: string }) => r.id === id,
    );
    expect(seen.voidReason).toMatch(/self-harm/);
  });

  it("covers what was filled in before the form was marked", async () => {
    const formId = await publishedForm();
    const { participantId } = await admit(db, { workerId: chwId, actorId: directorId });
    const done = await filledIn(chw, participantId, formId);
    const open = (await chw.post(`/api/participants/${participantId}/assessments`, { formId, mode: "with_staff" })).body.id;
    expect((await chw.get(`/api/assessments/${done}`)).status).toBe(200);

    await manager.put(`/api/assessment-forms/${formId}/clinical`, { clinical: true });

    expect((await chw.get(`/api/assessments/${done}`)).status).toBe(403);
    expect((await chw.patch(`/api/assessments/${open}/answers`, { answers: { [mood]: "Fine" } })).status).toBe(403);
    expect((await chw.post(`/api/assessments/${open}/complete`)).status).toBe(403);
    expect((await chw.post(`/api/assessments/${done}/void`, { reason: "wrong client" })).status).toBe(403);
    expect((await chw.get(`/api/assessments/${open}`)).status).toBe(403);
    // Refused, so nothing changed.
    expect((await director.get(`/api/assessments/${open}`)).body.answers).toEqual({});
    expect((await director.get(`/api/assessments/${done}`)).body.status).toBe("completed");
  });

  it("answers someone off the case exactly as for a form that doesn't exist", async () => {
    const formId = await publishedForm({ clinical: true });
    const { participantId } = await admit(db, { workerId: internId, actorId: directorId });
    const id = await filledIn(intern, participantId, formId);
    const theirs = await otherChw.get(`/api/assessments/${id}`);
    const missing = await otherChw.get(`/api/assessments/${randomUUID()}`);
    expect(theirs.status).toBe(404);
    expect(theirs.body).toEqual(missing.body);
    expect((await otherChw.patch(`/api/assessments/${id}/answers`, { answers: {} })).status).toBe(404);
  });
});

describe("who works on one", () => {
  it("refuses a worker who isn't clinical staff every way of starting it, on their own client", async () => {
    const formId = await publishedForm({ clinical: true });
    const { participantId } = await admit(db, { workerId: chwId, actorId: directorId });
    for (const path of ["assessments", "kiosk-sessions", "assessment-links"]) {
      const res = await chw.post(`/api/participants/${participantId}/${path}`, { formId, mode: "with_staff" });
      expect(res.status, path).toBe(403);
      expect(res.body.message).toMatch(/clinical form/);
    }
    expect((await chw.get(`/api/participants/${participantId}/assessments`)).body).toEqual([]);

    // An unmarked form still starts every way.
    const plain = await publishedForm();
    expect((await chw.post(`/api/participants/${participantId}/assessments`, { formId: plain, mode: "with_staff" })).status).toBe(201);
    expect((await chw.post(`/api/participants/${participantId}/kiosk-sessions`, { formId: plain })).status).toBe(201);
  });

  it("lets clinical staff send one to the participant, and keeps its link and kiosk out of others' hands", async () => {
    const formId = await publishedForm({ clinical: true });
    const { participantId } = await admit(db, { workerId: internId, actorId: directorId });
    const sent = await intern.post(`/api/participants/${participantId}/assessment-links`, { formId });
    expect(sent.status).toBe(201);
    const [row] = (await intern.get(`/api/participants/${participantId}/assessments`)).body;
    expect(row.link).not.toBeNull();

    const [seen] = (await manager.get(`/api/participants/${participantId}/assessments`)).body;
    expect(seen.restricted).toBe(true);
    expect(seen.link).toBeNull();
    expect(seen.kiosk).toBeNull();
    // The director is clinical but the manager reads everyone and isn't;
    // neither link nor kiosk can be replaced by somebody it's hidden from.
    const notClinicalWriter = await signIn(
      app,
      (await staffWith(db, ["participants.read.all", "assessments.write", "notes.write"])).email,
    );
    expect((await notClinicalWriter.post(`/api/assessments/${row.id}/link`)).status).toBe(403);
    expect((await notClinicalWriter.post(`/api/assessments/${row.id}/kiosk`)).status).toBe(403);
    expect((await notClinicalWriter.post(`/api/assessments/${row.id}/link/revoke`)).status).toBe(403);
    expect((await director.post(`/api/assessments/${row.id}/kiosk`)).status).toBe(201);
  });
});

describe("in the whole-record export", () => {
  it("lists a clinical form for someone who isn't clinical staff, without its answers, and says so", async () => {
    const formId = await publishedForm({ clinical: true });
    const plain = await publishedForm();
    const { participantId } = await admit(db, { workerId: internId, actorId: directorId });
    await filledIn(intern, participantId, formId);
    await filledIn(intern, participantId, plain);

    const exported = await qa.post(`/api/participants/${participantId}/record-export`, { purpose: "transfer_of_care" });
    expect(exported.status).toBe(200);
    const restricted = exported.body.assessments.filter((a: { restricted: boolean }) => a.restricted);
    expect(restricted).toHaveLength(1);
    expect(JSON.stringify(restricted)).not.toMatch(/eviction|mood/);
    expect(restricted[0]).toMatchObject({ clinical: true, answers: [], status: "completed" });
    // The plain form keeps its answers.
    const open = exported.body.assessments.find((a: { restricted: boolean }) => !a.restricted);
    expect(open.answers[0].answer).toMatch(/eviction/);
    expect(exported.body.omitted.join(" ")).toMatch(/clinical forms/);

    const full = await clinicalExporter.post(`/api/participants/${participantId}/record-export`, { purpose: "transfer_of_care" });
    expect(full.body.assessments.every((a: { restricted: boolean; answers: unknown[] }) => !a.restricted && a.answers.length === 1)).toBe(true);
    expect(full.body.omitted.join(" ")).not.toMatch(/clinical forms/);
  });
});
