import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { assessmentFormVersions, assessmentQuestions, auditLog, documents } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import {
  MAX_FILES_PER_ITEM,
  formSections,
  publishProblems,
  saveQuestionsSchema,
  visibleQuestionIds,
  withSectionHeadings,
  type FormQuestionInput,
} from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, isoDaysAgo } from "./support/fixtures.js";

// Sections, document uploads and information in the form builder
// (migration 0050), and the files uploaded on a form.

let app: FastifyInstance;
let db: Db;
let director: Client; // clinical staff, builds forms, reads every record
let directorId: string;
let manager: Client; // reads every record, not clinical staff
let chw: Client;
let chwId: string;
let exporter: Client; // exports, not clinical staff

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  manager = await signIn(app, (await staff(db, "program_manager")).email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  exporter = await signIn(app, (await staffWith(db, ["records.export", "participants.read.all"])).email);
});
afterAll(async () => app?.close());

const ids = {
  intro: randomUUID(),
  hasId: randomUUID(),
  idSection: randomUUID(),
  idCard: randomUUID(),
  idNumber: randomUUID(),
  other: randomUUID(),
  letter: randomUUID(),
};
const whenHasId = { mode: "all" as const, conditions: [{ questionId: ids.hasId, op: "eq" as const, value: "yes" }] };
const items: FormQuestionInput[] = [
  { stableId: ids.intro, kind: "info", prompt: "Before you start", helpText: "Have your ID with you.\n\n- A license\n- Or a passport", required: false, options: [] },
  { stableId: ids.hasId, kind: "question", type: "yes_no", prompt: "Do you have an ID?", required: true, options: [] },
  { stableId: ids.idSection, kind: "section", prompt: "Your ID", required: false, options: [], showIf: whenHasId },
  { stableId: ids.idCard, kind: "document", prompt: "Photo of your ID", helpText: "Front and back", required: true, options: [] },
  { stableId: ids.idNumber, kind: "question", type: "short_text", prompt: "ID number", required: false, options: [] },
  { stableId: ids.other, kind: "section", prompt: "Anything else", required: false, options: [] },
  { stableId: ids.letter, kind: "document", prompt: "Any letters", required: false, options: [] },
];

async function publishedForm(opts: { clinical?: boolean; questions?: FormQuestionInput[] } = {}) {
  const form = await director.post("/api/assessment-forms", { name: `Items ${randomUUID().slice(0, 6)}`, clinical: opts.clinical });
  const v = form.body.draftVersionId as string;
  expect((await director.put(`/api/assessment-versions/${v}/questions`, { questions: opts.questions ?? items })).status).toBe(200);
  expect((await director.post(`/api/assessment-versions/${v}/publish`)).status).toBe(200);
  return { formId: form.body.id as string, versionId: v, name: form.body.name as string };
}

const PDF = Buffer.from("%PDF-1.4\n% an ID card\n");
const meta = (itemId: string, filename = "id-front.pdf") => ({ itemId, filename, contentType: "application/pdf", sizeBytes: PDF.length });
type Upload = { url: string; headers: Record<string, string> };
const put = (upload: Upload) => app.inject({ method: "PUT", url: upload.url, headers: upload.headers, payload: PDF });

async function started(formId: string, as: Client = chw, workerId = chwId) {
  const { participantId } = await admit(db, { workerId, actorId: directorId });
  const a = await as.post(`/api/participants/${participantId}/assessments`, { formId, mode: "with_staff" });
  expect(a.status).toBe(201);
  return { participantId, id: a.body.id as string };
}

async function addFile(as: Client, id: string, itemId: string, filename?: string) {
  const start = await as.post(`/api/assessments/${id}/files`, meta(itemId, filename));
  expect(start.status).toBe(201);
  expect((await put(start.body.upload)).statusCode).toBe(200);
  const done = await as.post(`/api/assessments/${id}/files/${start.body.documentId}/confirm`);
  expect(done.status).toBe(200);
  return start.body.documentId as string;
}

describe("the engine", () => {
  const ordered = items.map((q, i) => ({ ...q, sortOrder: i }));

  it("skips everything under a section whose rule doesn't hold, up to the next heading", () => {
    const no = visibleQuestionIds(ordered, { [ids.hasId]: "no" });
    expect([...no]).toEqual([ids.intro, ids.hasId, ids.other, ids.letter]);
    const yes = visibleQuestionIds(ordered, { [ids.hasId]: "yes" });
    expect(yes.size).toBe(items.length);
  });

  it("doesn't let an answer inside a skipped section reveal anything after it", () => {
    const late = randomUUID();
    const withFollowUp = [
      ...ordered,
      {
        stableId: late,
        sortOrder: 99,
        kind: "question",
        showIf: { mode: "all", conditions: [{ questionId: ids.idNumber, op: "answered" }] },
      },
    ];
    expect(visibleQuestionIds(withFollowUp, { [ids.hasId]: "yes", [ids.idNumber]: "D123" }).has(late)).toBe(true);
    expect(visibleQuestionIds(withFollowUp, { [ids.hasId]: "no", [ids.idNumber]: "D123" }).has(late)).toBe(false);
  });

  it("groups by heading, and an older version by the section each question names", () => {
    expect(formSections(items).map((g) => [g.heading, g.items.length])).toEqual([
      [null, 2],
      ["Your ID", 2],
      ["Anything else", 1],
    ]);
    const older = [
      { prompt: "a", section: "Housing" },
      { prompt: "b", section: "Housing" },
      { prompt: "c", section: null },
    ];
    expect(formSections(older).map((g) => [g.heading, g.items.length])).toEqual([["Housing", 2], [null, 1]]);
  });

  it("turns sections named on questions into headings, never filing a question under somebody else's", () => {
    const older = [
      { kind: "question", prompt: "first", section: null },
      { kind: "question", prompt: "a", section: "Housing" },
      { kind: "question", prompt: "b", section: "Housing" },
      { kind: "question", prompt: "c", section: null },
      { kind: "question", prompt: "d", section: null },
      { kind: "question", prompt: "e", section: "Needs" },
    ];
    const made = withSectionHeadings<{ kind: string; prompt: string; section: string | null }>(older, (title) => ({
      kind: "section",
      prompt: title,
      section: null,
    }));
    expect(made.map((q) => (q.kind === "section" ? `# ${q.prompt}` : q.prompt))).toEqual([
      "first", "# Housing", "a", "b", "# More questions", "c", "d", "# Needs", "e",
    ]);
    expect(made.every((q) => !q.section)).toBe(true);
    // Done once: headings already there are left alone.
    expect(withSectionHeadings(made, () => { throw new Error("nothing to add"); })).toEqual(made);
  });

  it("says what a form still needs before it goes live", () => {
    const messages = (list: FormQuestionInput[]) =>
      publishProblems(list.map((q, i) => ({ ...q, sortOrder: i }))).map((p) => p.message);
    expect(messages(items)).toEqual([]);
    expect(messages([items[2], items[0]].map((q) => ({ ...q, showIf: null })))).toEqual([
      "A form needs at least one question or document",
    ]);
    expect(messages([items[6], { ...items[0], helpText: "  " }])).toEqual(['"Before you start" needs some text']);
    // A rule follows an answer. An upload and a heading haven't one.
    for (const target of [ids.idCard, ids.idSection]) {
      const rule = { mode: "all" as const, conditions: [{ questionId: target, op: "answered" as const }] };
      expect(messages([...items, { ...items[4], stableId: randomUUID(), prompt: "Late", showIf: rule }])).toEqual([
        '"Late" depends on a question that doesn\'t come before it',
      ]);
    }
    const compares = { mode: "all" as const, conditions: [{ questionId: ids.hasId, op: "gt" as const, value: 3 }] };
    expect(messages([items[1], { ...items[4], showIf: compares }])).toEqual([
      '"ID number" compares a number with an answer that isn\'t one',
    ]);
  });

  it("takes long text for information only, and a question only with a kind of answer", () => {
    const save = (q: object) => saveQuestionsSchema.safeParse({ questions: [q] }).success;
    const long = "x".repeat(5000);
    expect(save({ ...items[0], helpText: long })).toBe(true);
    expect(save({ ...items[3], helpText: long })).toBe(false);
    expect(save({ stableId: randomUUID(), prompt: "No type", options: [] })).toBe(false);
    // What a builder page loaded before 0050 sends.
    expect(save({ stableId: randomUUID(), type: "short_text", prompt: "Old page", options: [] })).toBe(true);
  });
});

describe("building one", () => {
  it("keeps each kind in order through save, publish and the next draft, with only what the kind has", async () => {
    const { formId, versionId } = await publishedForm({
      questions: items.map((q) =>
        q.kind === "section" || q.kind === "info" ? { ...q, required: true, type: "short_text", section: "stray" } : q,
      ),
    });
    const live = (await director.get(`/api/assessment-versions/${versionId}`)).body.questions;
    expect(live.map((q: { kind: string }) => q.kind)).toEqual(items.map((q) => q.kind));
    expect(live[0]).toMatchObject({ type: null, required: false, section: null, helpText: items[0].helpText });
    expect(live[2]).toMatchObject({ type: null, required: false, helpText: null, showIf: whenHasId });
    expect(live[3]).toMatchObject({ type: null, required: true });

    const draft = await director.post(`/api/assessment-forms/${formId}/drafts`);
    const copied = (await director.get(`/api/assessment-versions/${draft.body.id}`)).body.questions;
    const shape = (list: { id: string; versionId: string }[]) => list.map(({ id: _i, versionId: _v, ...q }) => q);
    expect(shape(copied)).toEqual(shape(live));

    const [published] = await db
      .select({ detail: auditLog.detail })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, formId), eq(auditLog.action, "assessment_form.published")));
    expect(published.detail).toBe("version 1, 2 questions");
  });

  it("gives the next draft of an older form headings, and leaves the published version as written", async () => {
    const a = randomUUID();
    const b = randomUUID();
    const q = { type: "short_text" as const, required: false, options: [] };
    const { formId, versionId } = await publishedForm({
      questions: [
        { ...q, stableId: a, prompt: "Where do you sleep?", section: "Housing" },
        { ...q, stableId: b, prompt: "What do you need?", section: "Needs" },
      ],
    });
    const draft = await director.post(`/api/assessment-forms/${formId}/drafts`);
    const now = (await director.get(`/api/assessment-versions/${draft.body.id}`)).body.questions;
    expect(now.map((x: { kind: string; prompt: string; section: string | null }) => [x.kind, x.prompt, x.section])).toEqual([
      ["section", "Housing", null],
      ["question", "Where do you sleep?", null],
      ["section", "Needs", null],
      ["question", "What do you need?", null],
    ]);
    expect([now[1].stableId, now[3].stableId]).toEqual([a, b]);
    const live = (await director.get(`/api/assessment-versions/${versionId}`)).body.questions;
    expect(live.map((x: { section: string }) => x.section)).toEqual(["Housing", "Needs"]);
    expect((await director.post(`/api/assessment-versions/${draft.body.id}/publish`)).status).toBe(200);
  });

  it("refuses an item that was another kind in an earlier version", async () => {
    const { formId } = await publishedForm();
    const draft = await director.post(`/api/assessment-forms/${formId}/drafts`);
    const changed = items.map((q) => (q.stableId === ids.letter ? { ...q, kind: "question" as const, type: "long_text" as const } : q));
    await director.put(`/api/assessment-versions/${draft.body.id}/questions`, { questions: changed });
    const refused = await director.post(`/api/assessment-versions/${draft.body.id}/publish`);
    expect(refused.status).toBe(422);
    expect(refused.body.message).toMatch(/was something else in an earlier version/);
  });

  it("is held to a kind of answer on questions only by the database too", async () => {
    const { versionId } = await publishedForm();
    const row = { versionId, stableId: randomUUID(), sortOrder: 50, prompt: "x" };
    await expect(db.insert(assessmentQuestions).values({ ...row, kind: "question", type: null })).rejects.toThrow();
    await expect(db.insert(assessmentQuestions).values({ ...row, kind: "section", type: "short_text" })).rejects.toThrow();
    await expect(db.insert(assessmentQuestions).values({ ...row, kind: "consent" as never })).rejects.toThrow();
    expect(await db.select().from(assessmentFormVersions).where(eq(assessmentFormVersions.id, versionId))).toHaveLength(1);
  });
});

describe("a file on a form filled in with staff", () => {
  it("goes up as it's chosen, stays with the form, and lands on the record's documents", async () => {
    const { formId, name } = await publishedForm();
    const { participantId, id } = await started(formId);
    await chw.patch(`/api/assessments/${id}/answers`, { answers: { [ids.hasId]: "yes" } });

    const early = await chw.post(`/api/assessments/${id}/files`, meta(ids.idCard));
    // Not there until storage has it.
    expect((await chw.post(`/api/assessments/${id}/files/${early.body.documentId}/confirm`)).status).toBe(409);
    expect((await chw.get(`/api/assessments/${id}`)).body.files).toEqual([]);

    const fileId = await addFile(chw, id, ids.idCard);
    expect((await chw.get(`/api/assessments/${id}`)).body.files).toEqual([
      { id: fileId, itemId: ids.idCard, originalFilename: "id-front.pdf", sizeBytes: PDF.length, status: "uploaded" },
    ]);
    const [doc] = (await chw.get(`/api/participants/${participantId}/documents`)).body;
    expect(doc).toMatchObject({ id: fileId, description: "Photo of your ID", formName: name, restricted: false });
    expect((await chw.get(`/api/documents/${fileId}/download-url`)).status).toBe(200);

    const [line] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, participantId), eq(auditLog.action, "document.uploaded")));
    expect(line.actorUserId).toBe(chwId);
    expect(line.detail).toContain(name);
    expect(line.detail).not.toMatch(/ID|front/);
  });

  it("holds completion for a required one, only while it's asked for", async () => {
    const { formId } = await publishedForm();
    const { id } = await started(formId);
    await chw.patch(`/api/assessments/${id}/answers`, { answers: { [ids.hasId]: "yes" } });
    const held = await chw.post(`/api/assessments/${id}/complete`);
    expect(held.status).toBe(422);
    expect(held.body.message).toBe('Still to answer: "Photo of your ID"');
    await addFile(chw, id, ids.idCard);
    expect((await chw.post(`/api/assessments/${id}/complete`)).status).toBe(200);

    const other = await started(formId);
    await chw.patch(`/api/assessments/${other.id}/answers`, { answers: { [ids.hasId]: "no" } });
    expect((await chw.post(`/api/assessments/${other.id}/complete`)).status).toBe(200);
  });

  it("can be taken off until the form is finished: voided, not deleted, and no longer counted", async () => {
    const { formId } = await publishedForm();
    const { id } = await started(formId);
    await chw.patch(`/api/assessments/${id}/answers`, { answers: { [ids.hasId]: "yes" } });
    const wrong = await addFile(chw, id, ids.idCard, "wrong.pdf");
    expect((await chw.post(`/api/assessments/${id}/files/${wrong}/remove`)).status).toBe(200);
    expect((await chw.post(`/api/assessments/${id}/files/${wrong}/remove`)).status).toBe(409);
    const [kept] = await db.select().from(documents).where(eq(documents.id, wrong));
    expect(kept).toMatchObject({ status: "voided", voidedById: chwId, voidReason: "Taken off the form before it was finished" });
    expect((await chw.post(`/api/assessments/${id}/complete`)).status).toBe(422);

    const right = await addFile(chw, id, ids.idCard, "right.pdf");
    expect((await chw.post(`/api/assessments/${id}/complete`)).status).toBe(200);
    // Finished is final, for its files as for its answers.
    expect((await chw.post(`/api/assessments/${id}/files/${right}/remove`)).status).toBe(409);
    expect((await chw.post(`/api/assessments/${id}/files`, meta(ids.idCard))).status).toBe(409);
    const names = async () =>
      (await chw.get(`/api/assessments/${id}`)).body.files.map((f: { originalFilename: string; status: string }) => [f.originalFilename, f.status]);
    expect(await names()).toEqual([["right.pdf", "uploaded"]]);
    // Voided from the record later, the form says so rather than losing it.
    expect((await chw.post(`/api/documents/${right}/void`, { reason: "Blurred" })).status).toBe(200);
    expect(await names()).toEqual([["right.pdf", "voided"]]);
  });

  it("is refused where the form doesn't ask for one, past the limit, or of another type", async () => {
    const { formId } = await publishedForm();
    const { id } = await started(formId);
    for (const itemId of [ids.hasId, ids.idSection, ids.intro, randomUUID()]) {
      expect((await chw.post(`/api/assessments/${id}/files`, meta(itemId))).status).toBe(422);
    }
    expect((await chw.post(`/api/assessments/${id}/files`, { ...meta(ids.letter), contentType: "text/html" })).status).toBe(400);
    // An answer can't stand in for a file, or for a heading.
    expect((await chw.patch(`/api/assessments/${id}/answers`, { answers: { [ids.letter]: "sent by mail" } })).status).toBe(422);

    const starts = [];
    for (let i = 0; i <= MAX_FILES_PER_ITEM; i++) starts.push((await chw.post(`/api/assessments/${id}/files`, meta(ids.letter))).body);
    for (const s of starts) await put(s.upload);
    const landed = await Promise.all(starts.map((s) => chw.post(`/api/assessments/${id}/files/${s.documentId}/confirm`)));
    expect(landed.filter((r) => r.status === 200)).toHaveLength(MAX_FILES_PER_ITEM);
    expect(landed.filter((r) => r.status === 422)).toHaveLength(1);
    expect((await chw.post(`/api/assessments/${id}/files`, meta(ids.letter))).status).toBe(422);
  });

  it("belongs to its own form: not another's, and not checked in through the record's documents", async () => {
    const { formId } = await publishedForm();
    const a = await started(formId);
    const b = await started(formId);
    const fileId = await addFile(chw, a.id, ids.letter);
    expect((await chw.post(`/api/assessments/${b.id}/files/${fileId}/remove`)).status).toBe(404);
    const waiting = (await chw.post(`/api/assessments/${a.id}/files`, meta(ids.letter))).body;
    await put(waiting.upload);
    expect((await chw.post(`/api/assessments/${b.id}/files/${waiting.documentId}/confirm`)).status).toBe(404);
    expect((await chw.post(`/api/documents/${waiting.documentId}/confirm`)).status).toBe(409);
    const plain = (await chw.post(`/api/participants/${a.participantId}/documents`, {
      filename: "x.pdf", contentType: "application/pdf", sizeBytes: 10, description: "x",
    })).body.documentId;
    expect((await chw.post(`/api/assessments/${a.id}/files/${plain}/confirm`)).status).toBe(404);
    expect((await chw.post(`/api/assessments/${a.id}/files/not-an-id/remove`)).status).toBeGreaterThanOrEqual(400);
    expect((await chw.post(`/api/assessments/${a.id}/files/not-an-id/remove`)).status).toBeLessThan(500);
  });

  it("reads back in the whole-record export under its question and section", async () => {
    const { formId, name } = await publishedForm();
    const { participantId, id } = await started(formId);
    await chw.patch(`/api/assessments/${id}/answers`, { answers: { [ids.hasId]: "yes", [ids.idNumber]: "D123" } });
    await addFile(chw, id, ids.idCard, "front.pdf");
    await addFile(chw, id, ids.idCard, "back.pdf");
    await chw.post(`/api/assessments/${id}/complete`);
    const out = (await exporter.post(`/api/participants/${participantId}/record-export`, { purpose: "participant_request" })).body;
    const form = out.assessments.find((a: { formName: string }) => a.formName === name);
    expect(form.answers).toEqual([
      { section: null, question: "Do you have an ID?", answer: "Yes" },
      { section: "Your ID", question: "Photo of your ID", answer: "front.pdf\nback.pdf" },
      { section: "Your ID", question: "ID number", answer: "D123" },
    ]);
  });
});

describe("a file on a clinical form", () => {
  it("is clinical staff's only, like the answers, wherever it's listed", async () => {
    const { formId } = await publishedForm({ clinical: true });
    const { participantId, id } = await started(formId, director, directorId);
    const fileId = await addFile(director, id, ids.letter, "psych-eval.pdf");

    const list = async (as: Client) => (await as.get(`/api/participants/${participantId}/documents`)).body;
    expect((await list(director))[0]).toMatchObject({ originalFilename: "psych-eval.pdf", description: "Any letters", restricted: false });
    const [hidden] = await list(manager);
    expect(hidden).toMatchObject({ originalFilename: null, description: "File on a clinical form", restricted: true });
    expect(hidden.uploadedAt).toBeTruthy();

    expect((await manager.get(`/api/documents/${fileId}/download-url`)).status).toBe(403);
    const other = await staffWith(db, ["documents.write", "participants.read.all"]);
    expect((await (await signIn(app, other.email)).post(`/api/documents/${fileId}/void`, { reason: "x" })).status).toBe(403);
    expect((await director.get(`/api/documents/${fileId}/download-url`)).status).toBe(200);

    const out = await exporter.post(`/api/participants/${participantId}/record-export`, { purpose: "participant_request" });
    expect(JSON.stringify(out.body)).not.toMatch(/psych-eval|Any letters/);
    expect(out.body.omitted.join(" ")).toMatch(/files uploaded on clinical forms/);

    const logger = await signIn(app, (await staffWith(db, ["financial_assistance.write", "participants.read.all"])).email);
    const receipt = (documentId: string) =>
      logger.post(`/api/participants/${participantId}/financial-assistance`, {
        givenDate: isoDaysAgo(0), kind: "id_documents", amount: "33.00", paidTo: "DMV", method: "card", documentId,
      });
    // A receipt's name is shown to everyone who sees the entry.
    expect((await receipt(fileId)).status).toBe(422);
    const plain = await director.post(`/api/participants/${participantId}/documents`, {
      filename: "r.pdf", contentType: "application/pdf", sizeBytes: PDF.length, description: "Receipt",
    });
    await put(plain.body.upload);
    await director.post(`/api/documents/${plain.body.documentId}/confirm`);
    expect((await receipt(plain.body.documentId)).status).toBe(201);
  });

  it("covers the files already on a form when it's marked", async () => {
    const { formId } = await publishedForm();
    const { participantId, id } = await started(formId);
    const fileId = await addFile(chw, id, ids.letter);
    expect((await chw.get(`/api/documents/${fileId}/download-url`)).status).toBe(200);
    await director.put(`/api/assessment-forms/${formId}/clinical`, { clinical: true });
    expect((await chw.get(`/api/documents/${fileId}/download-url`)).status).toBe(403);
    expect((await chw.get(`/api/participants/${participantId}/documents`)).body[0].restricted).toBe(true);
    expect((await chw.post(`/api/assessments/${id}/files`, meta(ids.letter))).status).toBe(403);
  });
});

// A participant's browser: no staff session, one cookie of its own.
function browser(base: string, open: { url: string; body: object }) {
  let cookie: string | undefined;
  const call = async (method: "GET" | "POST" | "PATCH", path: string, payload?: unknown, url = base + path) => {
    const res = await app.inject({ method, url, payload: payload as never, headers: cookie ? { cookie } : {} });
    const set = [res.headers["set-cookie"]].flat().find((c) => c?.startsWith("nmbm_"));
    if (set) cookie = set.split(";")[0];
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };
  return { open: () => call("POST", "", open.body, open.url), call };
}

describe.each(["link", "kiosk"] as const)("a file on the participant's own form (%s)", (way) => {
  async function handed(formId: string) {
    const { participantId } = await admit(db, { workerId: chwId, actorId: directorId });
    if (way === "link") {
      const s = (await chw.post(`/api/participants/${participantId}/assessment-links`, { formId })).body;
      const base = `/api/self-serve/${s.token}`;
      return { participantId, id: s.assessmentId as string, form: "", b: browser(base, { url: `${base}/unlock`, body: { passcode: s.passcode } }) };
    }
    const k = (await chw.post(`/api/participants/${participantId}/kiosk-sessions`, { formId })).body;
    return { participantId, id: k.assessmentId as string, form: "/form", b: browser("/api/kiosk", { url: "/api/kiosk/start", body: { code: k.code } }) };
  }

  it("takes the cookie, keeps the file when they stop, and names no staff member", async () => {
    const { formId } = await publishedForm();
    const { participantId, id, b, form } = await handed(formId);
    expect((await b.call("POST", "/files", meta(ids.idCard))).status).toBe(401);
    expect((await b.open()).status).toBe(200);
    await b.call("PATCH", "/answers", { answers: { [ids.hasId]: "yes" } });
    expect((await b.call("POST", "/submit")).status).toBe(422);

    const start = await b.call("POST", "/files", meta(ids.idCard));
    expect(start.status).toBe(201);
    await put(start.body.upload);
    const done = await b.call("POST", `/files/${start.body.documentId}/confirm`);
    const file = { id: start.body.documentId, itemId: ids.idCard, originalFilename: "id-front.pdf", sizeBytes: PDF.length };
    expect(done.body).toEqual(file);
    const view = (await b.call("GET", form)).body;
    expect(view.files).toEqual([file]);
    expect(view.questions.map((q: { kind: string }) => q.kind)).toEqual(items.map((q) => q.kind));

    const [doc] = await db.select().from(documents).where(eq(documents.id, file.id));
    expect(doc).toMatchObject({ uploadedById: null, participantId, assessmentId: id, status: "uploaded" });
    // Staff see it, and leave it to the participant.
    expect((await chw.get(`/api/assessments/${id}`)).body.files).toHaveLength(1);
    expect((await chw.post(`/api/assessments/${id}/files/${file.id}/remove`)).status).toBe(409);

    expect((await b.call("POST", "/submit")).status).toBe(200);
    expect((await b.call("POST", "/files", meta(ids.letter))).status).toBeGreaterThanOrEqual(401);
  });

  it("reaches that form's files and no other document", async () => {
    const { formId } = await publishedForm();
    const { participantId, b } = await handed(formId);
    await b.open();
    const elsewhere = await started(formId);
    const theirs = await addFile(chw, elsewhere.id, ids.letter);
    const onRecord = (await chw.post(`/api/participants/${participantId}/documents`, {
      filename: "x.pdf", contentType: "application/pdf", sizeBytes: 10, description: "x",
    })).body.documentId;
    for (const other of [theirs, onRecord]) {
      expect((await b.call("POST", `/files/${other}/confirm`)).status).toBe(404);
      expect((await b.call("POST", `/files/${other}/remove`)).status).toBe(404);
    }
    const start = await b.call("POST", "/files", meta(ids.letter));
    await put(start.body.upload);
    await b.call("POST", `/files/${start.body.documentId}/confirm`);
    expect((await b.call("POST", `/files/${start.body.documentId}/remove`)).status).toBe(200);
    const [gone] = await db.select().from(documents).where(eq(documents.id, start.body.documentId));
    expect(gone).toMatchObject({ status: "voided", voidedById: null });
  });
});
