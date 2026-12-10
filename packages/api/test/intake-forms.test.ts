import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, consents, documents, intakes, participants } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import {
  ageOn,
  INTAKE_CORE_FIELDS,
  intakePublishProblems,
  intakeSubmissionProblems,
  visibleIntakeItems,
  addDays,
  todayInOrg,
  type IntakeItem,
} from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, admit, unique, isoDaysAgo, retireIntakeForms } from "./support/fixtures.js";

/* ------------------------------------------------------------------ *
 * The engine, no database.
 * ------------------------------------------------------------------ */

const ids = {
  housed: randomUUID(),
  housingSection: randomUUID(),
  where: randomUUID(),
  idSection: randomUUID(),
  idCard: randomUUID(),
  guardianSection: randomUUID(),
  guardianName: randomUUID(),
  services: randomUUID(),
  release: randomUUID(),
  contactInstead: randomUUID(),
  tail: randomUUID(),
};

const item = (stableId: string, sortOrder: number, extra: Partial<IntakeItem>): IntakeItem => ({
  stableId,
  sortOrder,
  kind: "question",
  questionType: "short_text",
  title: `item ${sortOrder}`,
  required: false,
  options: [],
  signature: "none",
  ...extra,
});

const consentText = "I agree to receive services.";
const form: IntakeItem[] = [
  item(ids.housed, 0, { questionType: "yes_no", title: "Safe place tonight?", required: true }),
  item(ids.housingSection, 1, {
    kind: "section",
    questionType: null,
    title: "Housing",
    showIf: { mode: "all", conditions: [{ questionId: ids.housed, op: "eq", value: "no" }] },
  }),
  item(ids.where, 2, { title: "Where did you sleep?", required: true }),
  item(ids.idSection, 2.5, { kind: "section", questionType: null, title: "Identification" }),
  item(ids.idCard, 3, { kind: "document", questionType: null, title: "Photo ID", required: true }),
  item(ids.guardianSection, 4, {
    kind: "section",
    questionType: null,
    title: "Guardian",
    showIf: { mode: "all", conditions: [{ questionId: INTAKE_CORE_FIELDS.age, op: "lt", value: 18 }] },
  }),
  item(ids.guardianName, 5, { title: "Guardian's name", required: true }),
  item(ids.services, 6, {
    kind: "section",
    questionType: null,
    title: "Consents",
  }),
  item(ids.release, 7, {
    kind: "consent",
    questionType: null,
    title: "Release of information",
    body: consentText,
    consentType: "release_of_information",
  }),
  item(ids.contactInstead, 8, {
    title: "Who may we contact instead?",
    showIf: { mode: "all", conditions: [{ questionId: ids.release, op: "eq", value: "declined" }] },
  }),
  item(ids.tail, 9, {
    kind: "consent",
    questionType: null,
    title: "Consent to services",
    body: consentText,
    consentType: "general_services",
    required: true,
  }),
];

describe("which intake items show", () => {
  it("skips a whole section when its rule doesn't hold, whatever the items in it say", () => {
    const housed = visibleIntakeItems(form, { [ids.housed]: "yes" }, { age: 30 });
    expect(housed.has(ids.housingSection)).toBe(false);
    expect(housed.has(ids.where)).toBe(false);
    // The next section starts showing again.
    expect(housed.has(ids.services)).toBe(true);
    expect(housed.has(ids.tail)).toBe(true);

    const notHoused = visibleIntakeItems(form, { [ids.housed]: "no" }, { age: 30 });
    expect(notHoused.has(ids.where)).toBe(true);
    // Unanswered satisfies nothing: the section waits for the answer.
    expect(visibleIntakeItems(form, {}, { age: 30 }).has(ids.where)).toBe(false);
  });

  it("follows the age on the enrollment date and the health plan", () => {
    expect(visibleIntakeItems(form, {}, { age: 16 }).has(ids.guardianName)).toBe(true);
    expect(visibleIntakeItems(form, {}, { age: 18 }).has(ids.guardianName)).toBe(false);
    // No birthday to go on: the rule can't hold, so the section stays hidden.
    expect(visibleIntakeItems(form, {}, {}).has(ids.guardianName)).toBe(false);

    const medi = [
      item(ids.idCard, 0, {
        kind: "document",
        questionType: null,
        title: "Medi-Cal card",
        showIf: { mode: "all", conditions: [{ questionId: INTAKE_CORE_FIELDS.payer, op: "eq", value: "medi_cal" }] },
      }),
    ];
    expect(visibleIntakeItems(medi, {}, { payer: "medi_cal" }).has(ids.idCard)).toBe(true);
    expect(visibleIntakeItems(medi, {}, { payer: "kaiser" }).has(ids.idCard)).toBe(false);
  });

  it("reveals a question from a consent's answer", () => {
    expect(visibleIntakeItems(form, { [ids.release]: "declined" }, {}).has(ids.contactInstead)).toBe(true);
    expect(visibleIntakeItems(form, { [ids.release]: "agreed" }, {}).has(ids.contactInstead)).toBe(false);
  });

  it("counts whole years from date strings", () => {
    expect(ageOn("2008-12-10", "2026-12-09")).toBe(17);
    expect(ageOn("2008-12-09", "2026-12-09")).toBe(18);
    expect(ageOn("not a date", "2026-12-09")).toBeNull();
  });
});

describe("what a filled-in intake needs", () => {
  const ok = {
    answers: { [ids.housed]: "yes", [ids.release]: "agreed", [ids.tail]: "agreed" },
    documents: [{ itemId: ids.idCard, filename: "id.jpg", contentType: "image/jpeg" as const, sizeBytes: 100 }],
  };

  it("accepts a complete one", () => {
    expect(intakeSubmissionProblems(form, ok, { age: 30 }).problems).toEqual([]);
  });

  it("says everything missing at once: required answers, files and consents", () => {
    const { problems } = intakeSubmissionProblems(
      form,
      { answers: { [ids.housed]: "no", [ids.tail]: "declined" }, documents: [] },
      { age: 16 },
    );
    expect(problems).toEqual([
      '"Where did you sleep?" is required',
      '"Photo ID" needs a file',
      `"Guardian's name" is required`,
      '"Release of information" needs an answer: agrees or declines',
      '"Consent to services" has to be agreed to for admission',
    ]);
  });

  it("keeps only answers to items that show, and refuses files for ones that don't", () => {
    const { problems, answers } = intakeSubmissionProblems(
      form,
      { ...ok, answers: { ...ok.answers, [ids.where]: "a car" } },
      { age: 30 },
    );
    expect(problems).toEqual([]);
    expect(answers).not.toHaveProperty(ids.where);

    const hidden = intakeSubmissionProblems(
      form,
      { ...ok, documents: [...ok.documents, { itemId: ids.guardianName, filename: "x.pdf", contentType: "application/pdf", sizeBytes: 1 }] },
      { age: 30 },
    );
    expect(hidden.problems).toEqual(["A file was sent for something that isn't an upload on this form"]);
  });

  it("refuses answers to things the form doesn't ask, and answers that don't fit", () => {
    const { problems } = intakeSubmissionProblems(
      form,
      { ...ok, answers: { ...ok.answers, [randomUUID()]: "x", [ids.release]: "maybe" } },
      { age: 30 },
    );
    expect(problems).toContain("An answer was sent for something this intake form doesn't ask");
    expect(problems).toContain(`"Release of information" isn't one of the options`);
  });
});

describe("publishing an intake form", () => {
  it("passes a sound form", () => {
    expect(intakePublishProblems(form)).toEqual([]);
  });

  it("needs consent text, a rule that looks back, and options that still exist", () => {
    const broken = [
      item(ids.release, 0, { kind: "consent", questionType: null, title: "Release", body: " ", consentType: "release_of_information" }),
      item(ids.where, 1, {
        title: "Forward",
        showIf: { mode: "all", conditions: [{ questionId: ids.tail, op: "eq", value: "yes" }] },
      }),
      item(ids.tail, 2, { questionType: "yes_no", title: "Later" }),
      item(ids.housed, 3, {
        title: "Gone option",
        showIf: { mode: "all", conditions: [{ questionId: ids.tail, op: "eq", value: "perhaps" }] },
      }),
      item(ids.idCard, 4, {
        title: "Not a number",
        showIf: { mode: "all", conditions: [{ questionId: ids.tail, op: "gt", value: 3 }] },
      }),
    ];
    expect(intakePublishProblems(broken).map((p) => p.message)).toEqual([
      `"Release" needs the consent's text`,
      `"Forward" depends on something that isn't a question or consent before it`,
      `"Gone option" depends on an option the earlier question no longer has`,
      `"Not a number" compares a number with an answer that isn't one`,
    ]);
  });

  it("needs something to answer", () => {
    expect(intakePublishProblems([item(ids.services, 0, { kind: "section", questionType: null })])[0].message).toMatch(
      /at least one question/,
    );
  });
});

/* ------------------------------------------------------------------ *
 * Over HTTP.
 * ------------------------------------------------------------------ */

let app: FastifyInstance;
let db: Db;
let admin: Client;
let intakeDesk: Client;
let intakeDeskId: string;
let chw: Client;
let chwId: string;
let otherChw: Client;

const PNG = Buffer.from("\x89PNG\r\n\x1a\n a photo of an ID card");

beforeAll(async () => {
  ({ app, db } = await startApp());
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  const desk = await staff(db, "intake_specialist");
  intakeDeskId = desk.id;
  intakeDesk = await signIn(app, desk.email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
});
afterAll(async () => {
  if (db) await retireIntakeForms(db);
  await app?.close();
});

// The engine's form, as the builder would save it.
const asInput = (items: IntakeItem[]) => items.map(({ sortOrder: _s, ...i }) => i);

// Makes a published intake form from `items` and returns its ids.
async function publishedForm(items: IntakeItem[] = form, as: Client = admin) {
  const created = await as.post("/api/intake-forms", { name: unique("Intake ") });
  expect(created.status).toBe(201);
  const saved = await as.put(`/api/intake-versions/${created.body.draftVersionId}/items`, { items: asInput(items) });
  expect(saved.status).toBe(200);
  const published = await as.post(`/api/intake-versions/${created.body.draftVersionId}/publish`);
  expect(published.status).toBe(200);
  return { formId: created.body.id as string, versionId: created.body.draftVersionId as string };
}

function admission(versionId: string, extra: Record<string, unknown> = {}, intake: Record<string, unknown> = {}) {
  return {
    firstName: unique("F"),
    lastName: unique("L"),
    dateOfBirth: "1990-04-02",
    payer: "medi_cal",
    assignedWorkerId: chwId,
    startDate: isoDaysAgo(2),
    ...extra,
    intakeForm: {
      versionId,
      answers: { [ids.housed]: "no", [ids.where]: "a car", [ids.release]: "agreed", [ids.tail]: "agreed" },
      documents: [{ itemId: ids.idCard, filename: "license.png", contentType: "image/png", sizeBytes: PNG.length }],
      ...intake,
    },
  };
}

describe("building intake forms", () => {
  it("is for whoever holds intake.manage", async () => {
    expect((await chw.post("/api/intake-forms", { name: "Mine" })).status).toBe(403);
    expect((await intakeDesk.post("/api/intake-forms", { name: "Mine" })).status).toBe(403);
    expect((await intakeDesk.get("/api/intake-forms")).status).toBe(403);
    const pm = await signIn(app, (await staff(db, "program_manager")).email);
    expect((await pm.post("/api/intake-forms", { name: unique("PM ") })).status).toBe(201);
  });

  it("never changes a published version; a new draft keeps every item's id", async () => {
    const { formId, versionId } = await publishedForm();
    const edit = await admin.put(`/api/intake-versions/${versionId}/items`, { items: asInput(form) });
    expect(edit.status).toBe(409);

    const draft = await admin.post(`/api/intake-forms/${formId}/drafts`);
    expect(draft.status).toBe(201);
    expect((await admin.post(`/api/intake-forms/${formId}/drafts`)).status).toBe(409);
    const v2 = (await admin.get(`/api/intake-versions/${draft.body.id}`)).body;
    expect(v2.versionNumber).toBe(2);
    expect(v2.items.map((i: IntakeItem) => i.stableId)).toEqual(form.map((i) => i.stableId));
    expect(v2.items.find((i: IntakeItem) => i.stableId === ids.release).body).toBe(consentText);

    // Rewording the consent is a new version; the old one keeps its words.
    const reworded = asInput(form).map((i) => (i.stableId === ids.release ? { ...i, body: "New wording." } : i));
    expect((await admin.put(`/api/intake-versions/${draft.body.id}/items`, { items: reworded })).status).toBe(200);
    const v1 = (await admin.get(`/api/intake-versions/${versionId}`)).body;
    expect(v1.items.find((i: IntakeItem) => i.stableId === ids.release).body).toBe(consentText);
  });

  it("won't publish an item that changed kind since an earlier version", async () => {
    const { formId } = await publishedForm();
    const draft = (await admin.post(`/api/intake-forms/${formId}/drafts`)).body;
    const changed = asInput(form).map((i) => (i.stableId === ids.where ? { ...i, questionType: "date" as const } : i));
    await admin.put(`/api/intake-versions/${draft.id}/items`, { items: changed });
    const res = await admin.post(`/api/intake-versions/${draft.id}/publish`);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/changed kind since an earlier version/);
  });

  it("refuses to save a consent with no kind, and lists problems on publish", async () => {
    const created = (await admin.post("/api/intake-forms", { name: unique("Bad ") })).body;
    const noKind = await admin.put(`/api/intake-versions/${created.draftVersionId}/items`, {
      items: [{ stableId: randomUUID(), kind: "consent", title: "Release", body: "x" }],
    });
    expect(noKind.status).toBe(422);
    await admin.put(`/api/intake-versions/${created.draftVersionId}/items`, {
      items: [{ stableId: randomUUID(), kind: "consent", consentType: "other", title: "Release" }],
    });
    const res = await admin.post(`/api/intake-versions/${created.draftVersionId}/publish`);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/needs the consent's text/);
  });

  it("starts from the example as a draft that passes every publish check", async () => {
    const created = (await admin.post("/api/intake-forms", { name: unique("Example "), fromExample: true })).body;
    const v = (await admin.get(`/api/intake-versions/${created.draftVersionId}`)).body;
    expect(v.status).toBe("draft");
    expect(new Set(v.items.map((i: IntakeItem) => i.kind))).toEqual(new Set(["section", "info", "question", "document", "consent"]));
    expect((await admin.post(`/api/intake-versions/${created.draftVersionId}/publish`)).status).toBe(200);
  });

  it("offers active, published forms at intake, the default first; one default, never a retired one", async () => {
    const a = await publishedForm();
    const b = await publishedForm();
    const unpublished = (await admin.post("/api/intake-forms", { name: unique("Draft only ") })).body;
    expect((await admin.post(`/api/intake-forms/${unpublished.id}/default`)).status).toBe(409);

    expect((await admin.post(`/api/intake-forms/${b.formId}/default`)).status).toBe(200);
    let offered = (await intakeDesk.get("/api/intake-forms/in-use")).body as { id: string; isDefault: boolean }[];
    expect(offered[0]).toMatchObject({ id: b.formId, isDefault: true });
    expect(offered.some((f) => f.id === unpublished.id)).toBe(false);

    expect((await admin.post(`/api/intake-forms/${a.formId}/default`)).status).toBe(200);
    offered = (await intakeDesk.get("/api/intake-forms/in-use")).body;
    expect(offered.filter((f) => f.isDefault).map((f) => f.id)).toEqual([a.formId]);

    // Retiring the default leaves no default, and takes it off the page.
    expect((await admin.post(`/api/intake-forms/${a.formId}/active`, { active: false })).status).toBe(200);
    offered = (await intakeDesk.get("/api/intake-forms/in-use")).body;
    expect(offered.some((f) => f.id === a.formId || f.isDefault)).toBe(false);
    expect((await admin.post(`/api/intake-forms/${a.formId}/default`)).status).toBe(409);
  });

  it("lets a role that neither admits nor fills in forms see none of it", async () => {
    const billing = await signIn(app, (await staff(db, "billing_coordinator")).email);
    expect((await billing.get("/api/intake-forms/in-use")).status).toBe(403);
  });
});

async function putFile(upload: { url: string; headers: Record<string, string> }) {
  return app.inject({ method: "PUT", url: upload.url, headers: upload.headers, payload: PNG });
}

describe("admitting with the intake form", () => {
  it("records the intake, the consents agreed to and the files, in the admission", async () => {
    const { versionId } = await publishedForm();
    const res = await intakeDesk.post("/api/participants/intake", admission(versionId));
    expect(res.status).toBe(201);
    const participantId = res.body.participant.id;
    const intakeId = res.body.intake.id;
    expect(res.body.intake.uploads).toHaveLength(1);

    // The admitter isn't on this caseload, and finishes the upload anyway:
    // through the intake, as the person who filled it in.
    const [upload] = res.body.intake.uploads;
    expect((await putFile(upload.upload)).statusCode).toBe(200);
    expect((await intakeDesk.post(`/api/documents/${upload.documentId}/confirm`)).status).toBe(404);
    const confirmed = await intakeDesk.post(`/api/intakes/${intakeId}/documents/${upload.documentId}/confirm`);
    expect(confirmed.status).toBe(200);

    // The case manager sees it all on the record.
    const docs = (await chw.get(`/api/participants/${participantId}/documents`)).body;
    expect(docs).toEqual([expect.objectContaining({ description: "Photo ID", status: "uploaded" })]);
    const record = (await chw.get(`/api/participants/${participantId}`)).body;
    const fromIntake = record.consents.map((c: { formName: string }) => c.formName).sort();
    expect(fromIntake).toEqual(["Consent to services", "Release of information"]);
    const release = record.consents.find((c: { formName: string }) => c.formName === "Release of information");
    // M16: a year from enrollment, not from today.
    expect(release).toMatchObject({ type: "release_of_information", status: "active", signedDate: todayInOrg(), expiresDate: addDays(isoDaysAgo(2), 365) });

    const intake = (await chw.get(`/api/intakes/${intakeId}`)).body;
    expect(intake).toMatchObject({ participantId, versionNumber: 1 });
    expect(intake.answers).toEqual({ [ids.housed]: "no", [ids.where]: "a car", [ids.release]: "agreed", [ids.tail]: "agreed" });
    expect(intake.items.find((i: IntakeItem) => i.stableId === ids.release).body).toBe(consentText);
    expect(intake.consents).toHaveLength(2);
    expect(intake.documents).toEqual([expect.objectContaining({ itemId: ids.idCard, status: "uploaded" })]);
    expect((await chw.get(`/api/participants/${participantId}/intakes`)).body).toHaveLength(1);
  });

  it("records nothing for a consent declined, and keeps the answer", async () => {
    const { versionId } = await publishedForm();
    const res = await intakeDesk.post(
      "/api/participants/intake",
      admission(versionId, {}, {
        answers: { [ids.housed]: "yes", [ids.release]: "declined", [ids.contactInstead]: "My sister", [ids.tail]: "agreed" },
      }),
    );
    expect(res.status).toBe(201);
    const rows = await db.select().from(consents).where(eq(consents.intakeId, res.body.intake.id));
    expect(rows.map((r) => r.formName)).toEqual(["Consent to services"]);
    const [row] = await db.select().from(intakes).where(eq(intakes.id, res.body.intake.id));
    expect(row.answers[ids.release]).toBe("declined");
    expect(row.answers[ids.contactInstead]).toBe("My sister");
  });

  it("admits nobody when the intake form isn't complete", async () => {
    const { versionId } = await publishedForm();
    const body = admission(versionId, {}, { answers: { [ids.housed]: "yes", [ids.release]: "agreed", [ids.tail]: "declined" } });
    const res = await intakeDesk.post("/api/participants/intake", body);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/"Consent to services" has to be agreed to for admission/);
    const found = await db.select().from(participants).where(eq(participants.lastName, body.lastName));
    expect(found).toEqual([]);
  });

  it("asks a guardian's details only of somebody under 18 on the enrollment date", async () => {
    const { versionId } = await publishedForm();
    const startDate = isoDaysAgo(1);
    const seventeen = addDays(startDate, -(17 * 365 + 100));
    const minor = await intakeDesk.post("/api/participants/intake", admission(versionId, { dateOfBirth: seventeen, startDate }));
    expect(minor.status).toBe(422);
    expect(minor.body.message).toMatch(/"Guardian's name" is required/);
    const withGuardian = admission(versionId, { dateOfBirth: seventeen, startDate });
    (withGuardian.intakeForm.answers as Record<string, string>)[ids.guardianName] = "A. Guardian";
    expect((await intakeDesk.post("/api/participants/intake", withGuardian)).status).toBe(201);
  });

  it("sends the page back to reload when a new version is published mid-intake, and writes nothing", async () => {
    const { formId, versionId } = await publishedForm();
    const draft = (await admin.post(`/api/intake-forms/${formId}/drafts`)).body;
    expect((await admin.post(`/api/intake-versions/${draft.id}/publish`)).status).toBe(200);
    const body = admission(versionId);
    const res = await intakeDesk.post("/api/participants/intake", body);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("intake_version_changed");
    expect(await db.select().from(participants).where(eq(participants.lastName, body.lastName))).toEqual([]);
    // The same answers on the new version go through.
    expect((await intakeDesk.post("/api/participants/intake", admission(draft.id))).status).toBe(201);
  });

  it("refuses a retired form's version and one that was never published", async () => {
    const { formId, versionId } = await publishedForm();
    await admin.post(`/api/intake-forms/${formId}/active`, { active: false });
    expect((await intakeDesk.post("/api/participants/intake", admission(versionId))).status).toBe(409);
    const draft = (await admin.post("/api/intake-forms", { name: unique("Unpublished ") })).body;
    expect((await intakeDesk.post("/api/participants/intake", admission(draft.draftVersionId))).status).toBe(422);
  });

  it("finishes an intake's uploads only for the person who filled it in", async () => {
    const { versionId } = await publishedForm();
    const res = await intakeDesk.post("/api/participants/intake", admission(versionId));
    const [upload] = res.body.intake.uploads;
    await putFile(upload.upload);
    // The case manager can see the record, but didn't start this upload.
    expect((await chw.post(`/api/intakes/${res.body.intake.id}/documents/${upload.documentId}/confirm`)).status).toBe(404);
    // Another intake's id with this document: not found either.
    const other = await intakeDesk.post("/api/participants/intake", admission(versionId));
    expect(
      (await intakeDesk.post(`/api/intakes/${other.body.intake.id}/documents/${upload.documentId}/confirm`)).status,
    ).toBe(404);
  });

  it("audits the intake with the form's words and counts, never the answers", async () => {
    const { versionId } = await publishedForm();
    const res = await intakeDesk.post("/api/participants/intake", admission(versionId));
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "intake.recorded"), eq(auditLog.entityId, res.body.participant.id)));
    expect(entry.actorUserId).toBe(intakeDeskId);
    expect(entry.detail).toMatch(/v1 with staff: 4 answers, 2 consents agreed, 0 declined, 0 signatures, 1 files to upload$/);
    expect(entry.detail).not.toMatch(/a car/);
  });

  it("is required once an intake form is in use, and only then", async () => {
    await publishedForm();
    const { intakeForm: _f, ...plain } = admission(randomUUID());
    const refused = await intakeDesk.post("/api/participants/intake", plain);
    expect(refused.status).toBe(422);
    expect(refused.body.error).toBe("intake_required");
    // Before NMBM publish their first one there is nothing to fill in.
    await retireIntakeForms(db);
    const res = await intakeDesk.post("/api/participants/intake", plain);
    expect(res.status).toBe(201);
    expect(res.body.intake).toBeNull();
  });
});

describe("an intake on a record that has none", () => {
  it("is completed by the case manager on their own client, once per stay", async () => {
    const { versionId } = await publishedForm();
    const { participantId } = await admit(db, { workerId: chwId, actorId: chwId });
    const body = admission(versionId).intakeForm;
    expect((await otherChw.post(`/api/participants/${participantId}/intakes`, body)).status).toBe(404);
    const res = await chw.post(`/api/participants/${participantId}/intakes`, body);
    expect(res.status).toBe(201);
    expect(res.body.uploads).toHaveLength(1);
    expect((await chw.post(`/api/participants/${participantId}/intakes`, body)).status).toBe(409);
    // Read on the record by whoever can see it, and nobody else.
    expect((await chw.get(`/api/intakes/${res.body.intakeId}`)).status).toBe(200);
    expect((await otherChw.get(`/api/intakes/${res.body.intakeId}`)).status).toBe(404);
    expect((await otherChw.get(`/api/intakes/${randomUUID()}`)).status).toBe(404);
    expect((await otherChw.get(`/api/participants/${participantId}/intakes`)).status).toBe(404);
  });

  it("follows the health plan and age already on the record", async () => {
    const medi = [
      item(ids.idCard, 0, {
        kind: "document",
        questionType: null,
        title: "Medi-Cal card",
        required: true,
        showIf: { mode: "all", conditions: [{ questionId: INTAKE_CORE_FIELDS.payer, op: "eq", value: "medi_cal" }] },
      }),
      item(ids.where, 1, { title: "Anything else?" }),
    ];
    const { versionId } = await publishedForm(medi);
    const kaiser = await admit(db, { workerId: chwId, actorId: chwId, payer: "kaiser" });
    expect((await chw.post(`/api/participants/${kaiser.participantId}/intakes`, { versionId, answers: {} })).status).toBe(201);
    const mediCal = await admit(db, { workerId: chwId, actorId: chwId, payer: "medi_cal" });
    const res = await chw.post(`/api/participants/${mediCal.participantId}/intakes`, { versionId, answers: {} });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/"Medi-Cal card" needs a file/);
  });

  it("is refused on a closed record", async () => {
    const { versionId } = await publishedForm();
    const { participantId, episodeId } = await admit(db, { workerId: chwId, actorId: chwId });
    const sup = await signIn(app, (await staff(db, "clinical_director")).email);
    const closed = await sup.post(`/api/episodes/${episodeId}/close`, { closureReason: "completed" });
    expect(closed.status).toBe(200);
    const res = await sup.post(`/api/participants/${participantId}/intakes`, admission(versionId).intakeForm);
    expect(res.status).toBe(409);
  });

  it("is one per stay in the database too", async () => {
    const { versionId } = await publishedForm();
    const { participantId, episodeId } = await admit(db, { workerId: chwId, actorId: chwId });
    const row = { participantId, episodeId, versionId, answers: {}, recordedById: chwId, startedById: chwId, completedAt: new Date() };
    await db.insert(intakes).values(row);
    await expect(db.insert(intakes).values(row)).rejects.toThrow(/intakes_one_per_stay/);
  });

  it("ties a document to an intake only with the item that asked for it", async () => {
    const [fromIntake] = await db.select().from(documents).where(eq(documents.description, "Photo ID")).limit(1);
    await expect(db.update(documents).set({ intakeItemId: null }).where(eq(documents.id, fromIntake.id))).rejects.toThrow(
      /documents_intake_item/,
    );
  });
});
