import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { assessmentKioskSessions, assessmentLinks, consents, documents, intakeSignatures, intakes } from "@nmbm/db";
import { eq } from "drizzle-orm";
import {
  foldCoreRules,
  INTAKE_CORE_FIELDS,
  PNG_DATA_URL_PREFIX,
  visibleIntakeItems,
  type IntakeDocument,
  type IntakeItem,
  type IntakeSignature,
} from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import * as intakeForms from "../src/modules/intake-forms/service.js";
import { staff, admit, unique, isoDaysAgo, retireIntakeForms } from "./support/fixtures.js";

// Cameron, 2026-12-09: "An intake is always necessary, Add option for
// both types of signatures, and make the intake also doable via the
// kiosk or a link."

let app: FastifyInstance;
let db: Db;
let admin: Client;
let intakeDesk: Client;
let chw: Client;
let chwId: string;
let otherChw: Client;

beforeAll(async () => {
  ({ app, db } = await startApp());
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  intakeDesk = await signIn(app, (await staff(db, "intake_specialist")).email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
});
afterAll(async () => {
  if (db) await retireIntakeForms(db);
  await app?.close();
});

const ids = {
  housed: randomUUID(),
  where: randomUUID(),
  mediCalSection: randomUUID(),
  cin: randomUUID(),
  guardianSection: randomUUID(),
  guardian: randomUUID(),
  either: randomUUID(),
  idCard: randomUUID(),
  services: randomUUID(),
  drawn: randomUUID(),
  typed: randomUUID(),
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

const form: IntakeItem[] = [
  item(ids.housed, 0, { questionType: "yes_no", title: "Safe place tonight?", required: true }),
  item(ids.where, 1, {
    title: "Where did you sleep?",
    required: true,
    showIf: { mode: "all", conditions: [{ questionId: ids.housed, op: "eq", value: "no" }] },
  }),
  item(ids.mediCalSection, 2, {
    kind: "section",
    questionType: null,
    title: "Medi-Cal",
    showIf: { mode: "all", conditions: [{ questionId: INTAKE_CORE_FIELDS.payer, op: "eq", value: "medi_cal" }] },
  }),
  item(ids.cin, 3, { title: "CIN", required: true }),
  item(ids.guardianSection, 4, {
    kind: "section",
    questionType: null,
    title: "Guardian",
    showIf: { mode: "all", conditions: [{ questionId: INTAKE_CORE_FIELDS.age, op: "lt", value: 18 }] },
  }),
  item(ids.guardian, 5, { title: "Guardian's name", required: true }),
  item(ids.services, 6, { kind: "section", questionType: null, title: "Consents and ID" }),
  // A rule mixing the health plan with an answer: on the participant's
  // screen it keeps only the answer's half.
  item(ids.either, 7, {
    title: "Anything else?",
    showIf: {
      mode: "any",
      conditions: [
        { questionId: INTAKE_CORE_FIELDS.payer, op: "eq", value: "molina" },
        { questionId: ids.housed, op: "eq", value: "no" },
      ],
    },
  }),
  item(ids.idCard, 8, { kind: "document", questionType: null, title: "Photo ID", required: true }),
  item(ids.drawn, 9, {
    kind: "consent",
    questionType: null,
    title: "Consent to services",
    body: "I agree to receive services.",
    consentType: "general_services",
    required: true,
    signature: "drawn",
  }),
  item(ids.typed, 10, {
    kind: "consent",
    questionType: null,
    title: "Release of information",
    body: "I authorize the release.",
    consentType: "release_of_information",
    signature: "either",
  }),
];

const PHOTO = Buffer.from("\x89PNG\r\n\x1a\n a photo of an ID card");
// A real 1×1 PNG, as the signature pad would send.
const DRAWN = `${PNG_DATA_URL_PREFIX}iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=`;
const signatures: IntakeSignature[] = [
  { itemId: ids.drawn, kind: "drawn", image: DRAWN },
  { itemId: ids.typed, kind: "typed", typedName: "Pat Example" },
];
const photo: IntakeDocument = { itemId: ids.idCard, filename: "license.png", contentType: "image/png", sizeBytes: PHOTO.length };

async function publishedForm(items: IntakeItem[] = form) {
  const created = await admin.post("/api/intake-forms", { name: unique("Intake ") });
  const draft = created.body.draftVersionId as string;
  const saved = await admin.put(`/api/intake-versions/${draft}/items`, {
    items: items.map(({ sortOrder: _s, ...i }) => i),
  });
  expect(saved.status).toBe(200);
  const published = await admin.post(`/api/intake-versions/${draft}/publish`);
  expect(published.status).toBe(200);
  return { formId: created.body.id as string, versionId: draft };
}

let formId: string;
let versionId: string;
beforeAll(async () => {
  ({ formId, versionId } = await publishedForm());
});

function fields(extra: Record<string, unknown> = {}) {
  return {
    firstName: unique("F"),
    lastName: unique("L"),
    dateOfBirth: "1990-04-02",
    payer: "medi_cal",
    assignedWorkerId: chwId,
    startDate: isoDaysAgo(2),
    ...extra,
  };
}

const answers = { [ids.housed]: "no", [ids.where]: "a car", [ids.cin]: "91234567A", [ids.drawn]: "agreed", [ids.typed]: "agreed" };

async function putFile(upload: { url: string; headers: Record<string, string> }) {
  return app.inject({ method: "PUT", url: upload.url, headers: upload.headers, payload: PHOTO });
}

let addressSeq = 40;
// A tablet: its own address and cookie jar, no staff session.
function tablet() {
  const address = `10.0.1.${addressSeq++}`;
  let cookie: string | undefined;
  const call = async (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => {
    const res = await app.inject({
      method,
      url,
      remoteAddress: address,
      payload: payload as never,
      headers: cookie ? { cookie } : {},
    });
    const set = [res.headers["set-cookie"]].flat().find((c) => c?.startsWith("nmbm_kiosk="));
    if (set) cookie = /nmbm_kiosk=;/.test(set) ? undefined : set.split(";")[0];
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };
  return {
    start: (code: string) => call("POST", "/api/kiosk/start", { code }),
    view: () => call("GET", "/api/kiosk/form"),
    save: (a: Record<string, unknown>) => call("PATCH", "/api/kiosk/answers", { answers: a }),
    submitForm: () => call("POST", "/api/kiosk/submit"),
    submit: (body: unknown) => call("POST", "/api/kiosk/intake/submit", body),
    finish: () => call("POST", "/api/kiosk/intake/finish"),
  };
}

// A participant's own browser on their link.
function browser(token: string) {
  let cookie: string | undefined;
  const call = async (method: "GET" | "POST" | "PATCH", path: string, payload?: unknown) => {
    const res = await app.inject({
      method,
      url: `/api/self-serve/${token}${path}`,
      payload: payload as never,
      headers: cookie ? { cookie } : {},
    });
    const set = [res.headers["set-cookie"]].flat().find((c) => c?.startsWith("nmbm_form="));
    if (set) cookie = set.split(";")[0];
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };
  return {
    unlock: (passcode: string) => call("POST", "/unlock", { passcode }),
    view: () => call("GET", ""),
    save: (a: Record<string, unknown>) => call("PATCH", "/answers", { answers: a }),
    submit: (body: unknown) => call("POST", "/intake/submit", body),
    finish: () => call("POST", "/intake/finish"),
  };
}

async function admitTo(to: "kiosk" | "link", extra: Record<string, unknown> = {}) {
  const res = await intakeDesk.post("/api/participants/intake", { ...fields(extra), intakeHandoff: { formId, to } });
  expect(res.status).toBe(201);
  return { participantId: res.body.participant.id as string, intake: res.body.intake };
}

describe("rules on the health plan and age, on the participant's screen", () => {
  it("are decided before the form is shown, exactly as the full form would decide them", () => {
    const adultMediCal = { payer: "medi_cal", age: 30 };
    const folded = foldCoreRules(form, adultMediCal);
    const shown = folded.map((i) => i.stableId);
    expect(shown).toContain(ids.cin);
    // The guardian section and everything under it are gone, not hidden.
    expect(shown).not.toContain(ids.guardianSection);
    expect(shown).not.toContain(ids.guardian);
    // Nothing left names the health plan or age.
    const named = folded.flatMap((i) => ((i.showIf as { conditions?: { questionId: string }[] })?.conditions ?? []).map((c) => c.questionId));
    expect(named).not.toContain(INTAKE_CORE_FIELDS.payer);
    expect(named).not.toContain(INTAKE_CORE_FIELDS.age);
    // "Any" with the plan's half false keeps the answer's half.
    expect(folded.find((i) => i.stableId === ids.either)!.showIf).toEqual({
      mode: "any",
      conditions: [{ questionId: ids.housed, op: "eq", value: "no" }],
    });

    // Whatever the answers, the folded form shows what the full one does.
    for (const core of [adultMediCal, { payer: "molina", age: 16 }, { payer: null, age: 40 }]) {
      for (const a of [{}, { [ids.housed]: "no" }, { [ids.housed]: "yes" }]) {
        const full = visibleIntakeItems(form, a, core);
        const onScreen = visibleIntakeItems(foldCoreRules(form, core), a, {});
        expect([...onScreen].sort()).toEqual([...full].sort());
      }
    }
  });
});

describe("an intake is always necessary", () => {
  it("refuses an admission without one once a form is in use, and one with both", async () => {
    const none = await intakeDesk.post("/api/participants/intake", fields());
    expect(none.status).toBe(422);
    expect(none.body.error).toBe("intake_required");
    const both = await intakeDesk.post("/api/participants/intake", {
      ...fields(),
      intakeForm: { versionId, answers, documents: [photo], signatures },
      intakeHandoff: { formId, to: "kiosk" },
    });
    expect(both.status).toBe(422);
  });

  it("refuses a readmission without one, and opens it with the new stay", async () => {
    const { participantId, episodeId } = await admit(db, { workerId: chwId, actorId: chwId });
    const director = await signIn(app, (await staff(db, "clinical_director")).email);
    expect((await director.post(`/api/episodes/${episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    const readmit = { participantId, startDate: isoDaysAgo(0), assignedWorkerId: chwId };
    const refused = await director.post("/api/episodes", readmit);
    expect(refused.status).toBe(422);
    expect(refused.body.error).toBe("intake_required");

    const res = await director.post("/api/episodes", { ...readmit, intake: { formId, to: "link" } });
    expect(res.status).toBe(201);
    expect(res.body.intake.link.passcode).toMatch(/^\d+$/);
    const list = (await chw.get(`/api/participants/${participantId}/intakes`)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ episodeId: res.body.id, mode: "self", completedAt: null, link: { state: "live" } });
  });

  it("readmitted for staff, is finished on the record by the case manager", async () => {
    const { participantId, episodeId } = await admit(db, { workerId: chwId, actorId: chwId });
    const director = await signIn(app, (await staff(db, "clinical_director")).email);
    await director.post(`/api/episodes/${episodeId}/close`, { closureReason: "completed" });
    const res = await director.post("/api/episodes", {
      participantId,
      startDate: isoDaysAgo(0),
      assignedWorkerId: chwId,
      intake: { formId, to: "staff" },
    });
    expect(res.status).toBe(201);
    expect(res.body.intake).toMatchObject({ kiosk: null, link: null });
    const done = await chw.post(`/api/participants/${participantId}/intakes`, {
      versionId,
      answers,
      documents: [],
      signatures,
    });
    // The photo ID is required.
    expect(done.status).toBe(422);
    const ok = await chw.post(`/api/participants/${participantId}/intakes`, { versionId, answers, documents: [photo], signatures });
    expect(ok.status).toBe(201);
    expect(ok.body.intakeId).toBe(res.body.intake.id);
  });
});

describe("signatures on consents", () => {
  const admitWith = (sigs: unknown[]) =>
    intakeDesk.post("/api/participants/intake", {
      ...fields(),
      intakeForm: { versionId, answers, documents: [photo], signatures: sigs },
    });

  it("refuses an agreed consent without the signature it asks for", async () => {
    const missing = await admitWith([signatures[1]]);
    expect(missing.status).toBe(422);
    expect(missing.body.message).toMatch(/"Consent to services" needs a signature/);
    const wrongKind = await admitWith([{ itemId: ids.drawn, kind: "typed", typedName: "Pat" }, signatures[1]]);
    expect(wrongKind.status).toBe(422);
    expect(wrongKind.body.message).toMatch(/needs a drawn signature/);
  });

  it("refuses a drawn signature that isn't a PNG", async () => {
    const fake = `${PNG_DATA_URL_PREFIX}${Buffer.from("<svg>not a png</svg>").toString("base64")}`;
    const res = await admitWith([{ itemId: ids.drawn, kind: "drawn", image: fake }, signatures[1]]);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/didn't come through as an image/);
  });

  it("keeps typed and drawn signatures with the intake and shows them on it", async () => {
    const res = await admitWith(signatures);
    expect(res.status).toBe(201);
    const view = (await chw.get(`/api/intakes/${res.body.intake.id}`)).body;
    const byItem = Object.fromEntries(view.signatures.map((s: { itemId: string }) => [s.itemId, s]));
    expect(byItem[ids.drawn]).toMatchObject({ kind: "drawn", typedName: null, image: DRAWN });
    expect(byItem[ids.typed]).toMatchObject({ kind: "typed", typedName: "Pat Example", image: null });
  });

  it("files no signature beside a consent that was declined", async () => {
    const res = await intakeDesk.post("/api/participants/intake", {
      ...fields(),
      intakeForm: { versionId, answers: { ...answers, [ids.typed]: "declined" }, documents: [photo], signatures },
    });
    expect(res.status).toBe(201);
    const rows = await db.select().from(intakeSignatures).where(eq(intakeSignatures.intakeId, res.body.intake.id));
    expect(rows.map((r) => r.itemId)).toEqual([ids.drawn]);
  });

  it("is only for consents, in the builder and in the database", async () => {
    const created = await admin.post("/api/intake-forms", { name: unique("Sig ") });
    const draft = created.body.draftVersionId;
    await admin.put(`/api/intake-versions/${draft}/items`, {
      items: [{ stableId: randomUUID(), kind: "question", questionType: "short_text", title: "Name", required: false, options: [], signature: "typed" }],
    });
    // Saved as a plain question: the builder keeps only what belongs.
    const v = (await admin.get(`/api/intake-versions/${draft}`)).body;
    expect(v.items[0].signature).toBe("none");
    const [intake] = await db.select().from(intakes).limit(1);
    await expect(
      db.insert(intakeSignatures).values({ intakeId: intake.id, itemId: randomUUID(), kind: "typed" }),
    ).rejects.toThrow(/intake_signatures_kind/);
  });
});

describe("the intake on the kiosk", () => {
  it("hands the worker a code, and the tablet the form with nothing about the person", async () => {
    const { participantId, intake } = await admitTo("kiosk");
    expect(intake.kiosk.code).toHaveLength(6);
    expect(intake.link).toBeNull();
    const list = (await chw.get(`/api/participants/${participantId}/intakes`)).body;
    expect(list[0]).toMatchObject({ completedAt: null, mode: "self", kiosk: { state: "waiting" } });

    const t = tablet();
    expect((await t.view()).status).toBe(401);
    expect((await t.start(intake.kiosk.code)).status).toBe(200);
    const view = await t.view();
    expect(view.status).toBe(200);
    expect(Object.keys(view.body).sort()).toEqual(["answers", "formName", "idleMinutes", "items", "kind"]);
    expect(view.body.kind).toBe("intake");
    const text = JSON.stringify(view.body);
    expect(text).not.toContain("medi_cal");
    expect(text).not.toContain(INTAKE_CORE_FIELDS.age);
    expect(text).not.toContain(INTAKE_CORE_FIELDS.payer);
    expect(view.body.items.map((i: { stableId: string }) => i.stableId)).not.toContain(ids.guardian);
  });

  it("saves as the participant goes, and files it with no staff member named", async () => {
    const { participantId, intake } = await admitTo("kiosk");
    const t = tablet();
    await t.start(intake.kiosk.code);
    expect((await t.save({ [ids.housed]: "maybe" })).status).toBe(422);
    expect((await t.save({ [randomUUID()]: "x" })).status).toBe(422);
    expect((await t.save(answers)).status).toBe(200);
    // A form's submit isn't an intake's, and finishing waits for submit.
    expect((await t.submitForm()).status).toBe(409);
    expect((await t.finish()).status).toBe(401);

    const incomplete = await t.submit({ documents: [], signatures });
    expect(incomplete.status).toBe(422);
    expect(incomplete.body.message).toMatch(/"Photo ID" needs a file/);

    const sent = await t.submit({ documents: [photo], signatures });
    expect(sent.status).toBe(200);
    expect(sent.body.uploads).toHaveLength(1);
    expect((await putFile(sent.body.uploads[0].upload)).statusCode).toBeLessThan(300);
    // Saving after it's in is refused: the answers are filed.
    expect((await t.save({ [ids.where]: "changed" })).status).toBe(401);
    const done = await t.finish();
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ submitted: true, received: 1, missing: 0 });
    expect((await t.view()).status).toBe(401);

    const [row] = await db.select().from(intakes).where(eq(intakes.id, intake.id));
    expect(row.completedAt).not.toBeNull();
    expect(row.recordedById).toBeNull();
    const agreed = await db.select().from(consents).where(eq(consents.intakeId, intake.id));
    expect(agreed).toHaveLength(2);
    expect(agreed.every((c) => c.recordedById === null)).toBe(true);
    const [file] = await db.select().from(documents).where(eq(documents.intakeId, intake.id));
    expect(file).toMatchObject({ status: "uploaded", uploadedById: null });
    // On the record's documents, from the participant.
    const docs = (await chw.get(`/api/participants/${participantId}/documents`)).body;
    expect(docs.find((d: { id: string }) => d.id === file.id)).toMatchObject({ uploadedByName: null });
    const list = (await chw.get(`/api/participants/${participantId}/intakes`)).body;
    expect(list[0]).toMatchObject({ recordedByName: null, kiosk: null });
    expect(list[0].completedAt).not.toBeNull();
  });

  it("can be finished by the worker instead, which stops the tablet", async () => {
    const { participantId, intake } = await admitTo("kiosk");
    const t = tablet();
    await t.start(intake.kiosk.code);
    await t.save({ [ids.housed]: "no" });
    // The worker sees the answers so far.
    expect((await chw.get(`/api/intakes/${intake.id}`)).body.answers).toEqual({ [ids.housed]: "no" });
    // A newer version since doesn't matter: the intake keeps the one it
    // was opened on.
    const v2 = (await admin.post(`/api/intake-forms/${formId}/drafts`)).body;
    expect((await admin.post(`/api/intake-versions/${v2.id}/publish`)).status).toBe(200);
    // Filled in on the newer version's wording, it's refused.
    const onNewer = await chw.post(`/api/participants/${participantId}/intakes`, {
      versionId: v2.id,
      answers,
      documents: [photo],
      signatures,
    });
    expect(onNewer.status).toBe(409);
    const res = await chw.post(`/api/participants/${participantId}/intakes`, {
      versionId,
      answers,
      documents: [photo],
      signatures,
    });
    expect(res.status).toBe(201);
    expect(res.body.intakeId).toBe(intake.id);
    expect((await t.view()).status).toBe(401);
    const [session] = await db.select().from(assessmentKioskSessions).where(eq(assessmentKioskSessions.intakeId, intake.id));
    expect(session.endedAt).not.toBeNull();
    // And the participant can't file it a second time.
    expect((await t.submit({ documents: [photo], signatures })).status).toBe(401);
    // The newer version is what new intakes use from here on.
    versionId = v2.id;
  });

  it("gets a new code, or a link instead, from the worker whose case it is", async () => {
    const { intake } = await admitTo("kiosk");
    expect((await otherChw.post(`/api/intakes/${intake.id}/kiosk`)).status).toBe(404);
    const again = await chw.post(`/api/intakes/${intake.id}/kiosk`);
    expect(again.status).toBe(200);
    expect((await tablet().start(intake.kiosk.code)).status).toBe(404);
    expect((await tablet().start(again.body.code)).status).toBe(200);
    const link = await chw.post(`/api/intakes/${intake.id}/link`);
    expect(link.status).toBe(200);
    expect(link.body.token).toBeTruthy();
    expect((await chw.post(`/api/intakes/${intake.id}/kiosk/end`)).status).toBe(200);
    expect((await chw.post(`/api/intakes/${intake.id}/link/revoke`)).status).toBe(200);
    expect((await chw.post(`/api/intakes/${intake.id}/link/revoke`)).status).toBe(409);
  });
});

describe("the intake from a link", () => {
  it("opens with the passcode, and files the participant's own intake", async () => {
    const { intake } = await admitTo("link");
    expect(intake.kiosk).toBeNull();
    const p = browser(intake.link.token);
    expect((await p.view()).status).toBe(401);
    expect((await p.unlock(intake.link.passcode)).status).toBe(200);
    const view = await p.view();
    expect(Object.keys(view.body).sort()).toEqual(["answers", "formName", "items", "kind"]);
    expect(JSON.stringify(view.body)).not.toContain("medi_cal");
    await p.save(answers);
    const sent = await p.submit({ documents: [photo], signatures });
    expect(sent.status).toBe(200);
    // The file never arrived: the intake is in, the file waits, and the
    // record says so.
    const done = await p.finish();
    expect(done.body).toMatchObject({ received: 0, missing: 1 });
    expect((await p.view()).status).toBe(404);
    const [row] = await db.select().from(assessmentLinks).where(eq(assessmentLinks.intakeId, intake.id));
    expect(row.submittedAt).not.toBeNull();
    const [file] = await db.select().from(documents).where(eq(documents.intakeId, intake.id));
    expect(file.status).toBe("pending");
  });
});

describe("finishing one", () => {
  it("files it once, however two finishes race", async () => {
    const { intake } = await admitTo("kiosk");
    const [row] = await db.select().from(intakes).where(eq(intakes.id, intake.id));
    const prepared = await intakeForms.prepare(
      db,
      { versionId: row.versionId, answers, documents: [photo], signatures },
      { payer: "medi_cal", age: 38 },
      row.versionId,
    );
    const finish = () =>
      db.transaction((tx) => intakeForms.completePending(tx as unknown as Db, intake.id, prepared, chwId, "with staff"));
    await finish();
    await expect(finish()).rejects.toThrow(/already been finished/);
    expect(await db.select().from(consents).where(eq(consents.intakeId, intake.id))).toHaveLength(2);
  });
});

describe("in the database", () => {
  it("points a kiosk session or link at exactly one form or intake", async () => {
    const { participantId } = await admit(db, { workerId: chwId, actorId: chwId });
    const [intake] = await db.select().from(intakes).limit(1);
    const row = { codeHash: randomUUID(), createdById: chwId, codeExpiresAt: new Date() };
    await expect(db.insert(assessmentKioskSessions).values(row)).rejects.toThrow(/kiosk_one_target/);
    expect(participantId).toBeTruthy();
    await expect(
      db.insert(assessmentLinks).values({
        tokenHash: randomUUID(),
        passcodeHash: "x",
        passcodeSalt: "x",
        createdById: chwId,
        expiresAt: new Date(),
      }),
    ).rejects.toThrow(/links_one_target/);
    await db.insert(assessmentKioskSessions).values({ ...row, intakeId: intake.id });
  });

  it("names a staff member on every file but a participant's own intake upload", async () => {
    const { participantId } = await admit(db, { workerId: chwId, actorId: chwId });
    await expect(
      db.insert(documents).values({
        participantId,
        description: "x",
        storageKey: randomUUID(),
        originalFilename: "x.png",
        contentType: "image/png",
        sizeBytes: 1,
      }),
    ).rejects.toThrow(/documents_uploader/);
  });
});
