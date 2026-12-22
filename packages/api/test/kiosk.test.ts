import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { assessmentKioskSessions, auditLog, kioskCodeMisses } from "@nmbm/db";
import { and, eq, sql } from "drizzle-orm";
import {
  KIOSK_CODE_ALPHABET,
  KIOSK_MAX_MISSES_OVERALL,
  KIOSK_MAX_MISSES_PER_ADDRESS,
  type FormQuestionInput,
} from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit } from "./support/fixtures.js";

let app: FastifyInstance;
let db: Db;
let director: Client;
let directorId: string;
let chw: Client;
let chwId: string;
let chwEmail: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chwEmail = w.email;
  chw = await signIn(app, w.email);
});
afterAll(async () => app?.close());

const ids = { housed: randomUUID(), where: randomUUID() };
const questions: FormQuestionInput[] = [
  { stableId: ids.housed, type: "yes_no", prompt: "Do you have stable housing?", required: true, options: [] },
  {
    stableId: ids.where,
    type: "short_text",
    prompt: "Where are you staying?",
    required: true,
    options: [],
    showIf: { mode: "all", conditions: [{ questionId: ids.housed, op: "eq", value: "no" }] },
  },
];

let formId: string;
beforeAll(async () => {
  const form = (await director.post("/api/assessment-forms", { name: `Kiosk ${randomUUID().slice(0, 6)}` })).body;
  await director.put(`/api/assessment-versions/${form.draftVersionId}/questions`, { questions });
  await director.post(`/api/assessment-versions/${form.draftVersionId}/publish`);
  formId = form.id;
});

type Issued = { assessmentId: string; code: string; codeExpiresAt: string };

async function onKiosk(as: Client = chw, workerId = chwId) {
  const { participantId, episodeId } = await admit(db, { workerId, actorId: directorId });
  const res = await as.post(`/api/participants/${participantId}/kiosk-sessions`, { formId });
  expect(res.status).toBe(201);
  return { participantId, episodeId, ...(res.body as Issued) };
}

// Each test's tablet has its own address, so the miss counter one test
// runs up doesn't lock another out.
let addressSeq = 10;
// A tablet's browser: no staff session unless one is handed to it, and
// its own cookie once a code is in.
function tablet(startCookie?: string) {
  const address = `10.0.0.${addressSeq++}`;
  const jar = new Map<string, string>();
  if (startCookie) jar.set(startCookie.split("=")[0], startCookie);
  const call = async (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => {
    const res = await app.inject({
      method,
      url,
      remoteAddress: address,
      payload: payload as never,
      headers: jar.size ? { cookie: [...jar.values()].join("; ") } : {},
    });
    const sets = [res.headers["set-cookie"]].flat().filter((c): c is string => typeof c === "string");
    for (const c of sets) {
      const [pair] = c.split(";");
      const name = pair.split("=")[0];
      if (/Expires=Thu, 01 Jan 1970/.test(c) || pair.endsWith("=")) jar.delete(name);
      else jar.set(name, pair);
    }
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, setCookie: sets.find((c) => c.startsWith("nmbm_kiosk=")) };
  };
  return {
    address,
    jar,
    start: (code: string) => call("POST", "/api/kiosk/start", { code }),
    view: () => call("GET", "/api/kiosk/form"),
    save: (answers: Record<string, unknown>) => call("PATCH", "/api/kiosk/answers", { answers }),
    submit: () => call("POST", "/api/kiosk/submit"),
    leave: () => call("POST", "/api/kiosk/leave"),
    get: (url: string) => call("GET", url),
  };
}

// A code that is certainly not the one issued.
const notThe = (code: string) => (code === "AAAAAA" ? "CCCCCC" : "AAAAAA");

describe("starting a form on the kiosk", () => {
  it("gives the worker a short code, and keeps only its hash", async () => {
    const k = await onKiosk();
    expect(k.code).toHaveLength(6);
    for (const ch of k.code) expect(KIOSK_CODE_ALPHABET).toContain(ch);

    const [row] = await db
      .select()
      .from(assessmentKioskSessions)
      .where(eq(assessmentKioskSessions.assessmentId, k.assessmentId));
    expect(JSON.stringify(row)).not.toContain(k.code);

    const list = (await chw.get(`/api/participants/${k.participantId}/assessments`)).body;
    expect(list[0]).toMatchObject({ mode: "self", status: "in_progress", link: null, kiosk: { state: "waiting" } });
  });

  it("is only for someone who fills in forms, on their own caseload", async () => {
    const other = await staff(db, "community_health_worker");
    const theirs = await admit(db, { workerId: other.id, actorId: directorId });
    expect((await chw.post(`/api/participants/${theirs.participantId}/kiosk-sessions`, { formId })).status).toBe(404);

    const reader = await signIn(app, (await staffWith(db, ["participants.read.all"])).email);
    const mine = await admit(db, { workerId: chwId, actorId: directorId });
    expect((await reader.post(`/api/participants/${mine.participantId}/kiosk-sessions`, { formId })).status).toBe(403);
    expect((await app.inject({ method: "POST", url: `/api/participants/${mine.participantId}/kiosk-sessions`, payload: { formId } })).statusCode).toBe(401);
  });
});

describe("the tablet", () => {
  it("shows nothing without a code, then the form and nothing about the person", async () => {
    const k = await onKiosk();
    const t = tablet();
    expect((await t.view()).status).toBe(401);

    const bad = await t.start(notThe(k.code));
    expect(bad.status).toBe(404);

    // Typed the way people type a code read out to them.
    const ok = await t.start(`${k.code.slice(0, 3).toLowerCase()}-${k.code.slice(3)}`);
    expect(ok.status).toBe(200);
    expect(ok.setCookie).toMatch(/Path=\/api\/kiosk/);
    expect(ok.setCookie).toMatch(/HttpOnly/);
    expect(ok.setCookie).toMatch(/SameSite=Strict/);

    const view = await t.view();
    expect(view.status).toBe(200);
    expect(Object.keys(view.body).sort()).toEqual(["answers", "files", "formName", "idleMinutes", "kind", "questions"]);
    expect(JSON.stringify(view.body)).not.toContain(k.participantId);
    expect(JSON.stringify(view.body)).not.toContain(k.episodeId);
    expect((await chw.get(`/api/assessments/${k.assessmentId}`)).body.kiosk.state).toBe("in_use");
  });

  it("takes a code once", async () => {
    const k = await onKiosk();
    expect((await tablet().start(k.code)).status).toBe(200);
    expect((await tablet().start(k.code)).status).toBe(404);
  });

  it("gives two tablets typing the same code at once one session between them", async () => {
    const k = await onKiosk();
    const results = await Promise.all([tablet().start(k.code), tablet().start(k.code), tablet().start(k.code)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 404, 404]);
  });

  it("signs out a staff session in the same browser, even on a wrong code", async () => {
    const k = await onKiosk();
    const t = tablet(chw.cookie);
    expect((await t.get("/api/me")).status).toBe(200);
    expect((await t.start(notThe(k.code))).status).toBe(404);
    expect((await t.get("/api/me")).status).toBe(401);
    // The worker's own cookie, wherever else it was, is gone with it.
    expect((await chw.get("/api/me")).status).toBe(401);
    chw = await signIn(app, chwEmail);

    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, chwId), eq(auditLog.detail, "this browser was made a kiosk")));
    expect(entry.action).toBe("auth.signed_out");
  });

  it("opens nothing of the staff app", async () => {
    const k = await onKiosk();
    const t = tablet();
    await t.start(k.code);
    expect((await t.get(`/api/participants/${k.participantId}`)).status).toBe(401);
    expect((await t.get(`/api/assessments/${k.assessmentId}`)).status).toBe(401);
    expect((await t.get("/api/participants")).status).toBe(401);
  });

  it("doesn't let one tablet's cookie stand for another's session", async () => {
    const a = await onKiosk();
    const b = await onKiosk();
    const ta = tablet();
    await ta.start(a.code);
    await ta.save({ [ids.housed]: "yes" });
    const tb = tablet();
    await tb.start(b.code);
    expect((await tb.view()).body.answers).toEqual({});
    tb.jar.set("nmbm_kiosk", "nmbm_kiosk=made-up");
    expect((await tb.view()).status).toBe(401);
  });

  it("files the participant's answers as theirs, and the session dies on submit", async () => {
    const k = await onKiosk();
    const t = tablet();
    await t.start(k.code);

    expect((await t.save({ [ids.housed]: "maybe" })).status).toBe(422);
    await t.save({ [ids.housed]: "no" });
    const blocked = await t.submit();
    expect(blocked.status).toBe(422);
    expect(blocked.body.message).toMatch(/Where are you staying/);

    // Staff can't put words in the participant's mouth meanwhile.
    expect((await chw.patch(`/api/assessments/${k.assessmentId}/answers`, { answers: { [ids.housed]: "yes" } })).status).toBe(409);

    await t.save({ [ids.where]: "With my aunt" });
    expect((await t.submit()).status).toBe(200);

    const done = (await chw.get(`/api/assessments/${k.assessmentId}`)).body;
    expect(done).toMatchObject({
      mode: "self",
      status: "completed",
      completedById: null,
      answers: { [ids.housed]: "no", [ids.where]: "With my aunt" },
      kiosk: { state: "submitted" },
    });
    expect((await t.view()).status).toBe(401);
    // Spent by construction, not only because the form is no longer open.
    const [spent] = await db
      .select()
      .from(assessmentKioskSessions)
      .where(eq(assessmentKioskSessions.assessmentId, k.assessmentId));
    expect(spent.accessHash).toBeNull();

    const entries = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, k.participantId));
    expect(entries.find((e) => e.action === "assessment.kiosk_started")?.actorUserId).toBeNull();
    expect(entries.find((e) => e.action === "assessment.completed")?.actorUserId).toBeNull();
    expect(entries.find((e) => e.action === "assessment.kiosk_code_issued")?.actorUserId).toBe(chwId);
  });

  it("locks after a spell without a touch, and a new code carries on with the answers kept", async () => {
    const k = await onKiosk();
    const t = tablet();
    await t.start(k.code);
    await t.save({ [ids.housed]: "yes" });
    await db
      .update(assessmentKioskSessions)
      .set({ accessExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(assessmentKioskSessions.assessmentId, k.assessmentId));
    expect((await t.view()).status).toBe(401);
    expect((await chw.get(`/api/assessments/${k.assessmentId}`)).body.kiosk.state).toBe("timed_out");

    const fresh = await chw.post(`/api/assessments/${k.assessmentId}/kiosk`);
    expect(fresh.status).toBe(201);
    const again = tablet();
    await again.start(fresh.body.code);
    expect((await again.view()).body.answers).toEqual({ [ids.housed]: "yes" });
  });

  it("refuses a code that expired, was replaced, or whose form or enrollment closed", async () => {
    const expired = await onKiosk();
    await db
      .update(assessmentKioskSessions)
      .set({ codeExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(assessmentKioskSessions.assessmentId, expired.assessmentId));
    expect((await tablet().start(expired.code)).status).toBe(404);
    expect((await chw.get(`/api/assessments/${expired.assessmentId}`)).body.kiosk.state).toBe("code_expired");

    const replaced = await onKiosk();
    await chw.post(`/api/assessments/${replaced.assessmentId}/kiosk`);
    expect((await tablet().start(replaced.code)).status).toBe(404);

    const voided = await onKiosk();
    await chw.post(`/api/assessments/${voided.assessmentId}/void`, { reason: "Wrong form" });
    expect((await tablet().start(voided.code)).status).toBe(404);

    const closed = await onKiosk();
    const t = tablet();
    await t.start(closed.code);
    expect((await director.post(`/api/episodes/${closed.episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    expect((await t.view()).status).toBe(401);
  });

  it("ends when the participant stops, with answers kept and no one on staff named", async () => {
    const k = await onKiosk();
    const t = tablet();
    await t.start(k.code);
    await t.save({ [ids.housed]: "yes" });
    expect((await t.leave()).status).toBe(200);
    expect((await t.view()).status).toBe(401);
    const record = (await chw.get(`/api/assessments/${k.assessmentId}`)).body;
    expect(record).toMatchObject({ status: "in_progress", answers: { [ids.housed]: "yes" }, kiosk: { state: "ended" } });
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, k.participantId), eq(auditLog.action, "assessment.kiosk_ended")));
    expect(entry.actorUserId).toBeNull();
  });
});

describe("guessing codes", () => {
  it("locks an address out after too many misses, right code or not", async () => {
    const k = await onKiosk();
    const t = tablet();
    for (let i = 0; i < KIOSK_MAX_MISSES_PER_ADDRESS; i += 1) expect((await t.start(notThe(k.code))).status).toBe(404);
    const refused = await t.start(k.code);
    expect(refused.status).toBe(429);
    // Another tablet is unaffected, and the code is still good there.
    expect((await tablet().start(k.code)).status).toBe(200);
  });

  it("locks every address out once misses pile up across many", async () => {
    const k = await onKiosk();
    await db.insert(kioskCodeMisses).values(
      Array.from({ length: KIOSK_MAX_MISSES_OVERALL }, (_, i) => ({ address: `192.0.2.${i % 250}` })),
    );
    try {
      expect((await tablet().start(k.code)).status).toBe(429);
    } finally {
      // Aged out rather than removed, as the window would.
      await db.update(kioskCodeMisses).set({ at: sql`now() - interval '1 day'` });
    }
    expect((await tablet().start(k.code)).status).toBe(200);
  });
});

describe("the worker afterward", () => {
  it("can end a kiosk session from the record", async () => {
    const k = await onKiosk();
    const t = tablet();
    await t.start(k.code);
    expect((await chw.post(`/api/assessments/${k.assessmentId}/kiosk/end`)).status).toBe(200);
    expect((await t.view()).status).toBe(401);
    expect((await chw.get(`/api/assessments/${k.assessmentId}`)).body.kiosk.state).toBe("ended");
    expect((await chw.post(`/api/assessments/${k.assessmentId}/kiosk/end`)).status).toBe(409);
  });

  it("can put a link-started form on the kiosk, but not one staff are filling in", async () => {
    const { participantId } = await admit(db, { workerId: chwId, actorId: directorId });
    const sent = (await chw.post(`/api/participants/${participantId}/assessment-links`, { formId })).body;
    const code = await chw.post(`/api/assessments/${sent.assessmentId}/kiosk`);
    expect(code.status).toBe(201);
    expect((await tablet().start(code.body.code)).status).toBe(200);

    const withStaff = (await chw.post(`/api/participants/${participantId}/assessments`, { formId, mode: "with_staff" })).body;
    expect((await chw.post(`/api/assessments/${withStaff.id}/kiosk`)).status).toBe(409);
  });

  it("only acts on forms of participants they can see", async () => {
    const other = await staff(db, "community_health_worker");
    const k = await onKiosk(director, other.id);
    expect((await chw.post(`/api/assessments/${k.assessmentId}/kiosk`)).status).toBe(404);
    expect((await chw.post(`/api/assessments/${k.assessmentId}/kiosk/end`)).status).toBe(404);
  });
});
