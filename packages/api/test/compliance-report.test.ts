import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { assessments, auditLog, complianceSources, configListItems } from "@nmbm/db";
import { and, eq, isNotNull } from "drizzle-orm";
import { COVERAGE_ITEMS, INTAKE_CORE_FIELDS, REPORT_QUESTIONS, REPORT_TOPICS, todayInOrg, type ComplianceReport, type ReportClient, type ReportSource, type ReportTopic } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique, isoDaysAgo, retireIntakeForms } from "./support/fixtures.js";

// The compliance report off real records: that each fact reaches the check
// that reads it, who is shown whom, the spreadsheet, and the settings that
// say which of NMBM's forms answer what. What each question decides from
// those facts is in compliance-checks.test.ts.

let app: FastifyInstance;
let db: Db;
let admin: Client;
let adminId: string;
let director: Client;
let directorId: string;
let qa: Client;
let qaId: string;
let chw: Client;
let chwId: string;
let otherChw: Client;
let contractId: string;
let serviceLabel: string;
let serviceId: string;

// One form that answers everything: a yes/no, a follow-up only for a yes,
// and one question for each of the other topics.
const q = { needsHelp: randomUUID(), whatHelp: randomUUID(), programs: randomUUID(), successes: randomUUID(), strengths: randomUUID() };
let formId: string;

const choose = (topic: ReportTopic, sources: Partial<ReportSource>[], as = admin) => as.put(`/api/compliance/setup/${topic}`, { sources });
const everyTopic = async () => {
  const on = (questionId: string) => ({ formId, questionId });
  const picks: Record<ReportTopic, Partial<ReportSource>[]> = {
    ecm_assessment: [{ formId }],
    preventive_screening: [{ formId }],
    long_term_services: [on(q.needsHelp), on(q.whatHelp)],
    long_term_referral: [{ serviceId }],
    other_programs: [on(q.programs)],
    successes: [on(q.successes)],
    strengths: [on(q.strengths)],
  };
  for (const t of REPORT_TOPICS) {
    const res = await choose(t, picks[t]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }
};

beforeAll(async () => {
  ({ app, db } = await startApp());
  const a = await staff(db, "system_administrator");
  adminId = a.id;
  admin = await signIn(app, a.email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  const quality = await staff(db, "quality_assurance_coordinator");
  qaId = quality.id;
  qa = await signIn(app, quality.email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
  const billing = await signIn(app, (await staff(db, "billing_coordinator")).email);
  contractId = (await billing.post("/api/billing/contracts", { name: unique("Kaiser ECM "), payer: "kaiser", invoicePayerName: "Kaiser" })).body.id;
  serviceLabel = unique("In-home support ");
  [{ id: serviceId }] = await db.insert(configListItems).values({ listKey: "referral_services", label: serviceLabel, createdById: directorId }).returning({ id: configListItems.id });

  const form = (await director.post("/api/assessment-forms", { name: unique("ECM assessment ") })).body;
  const text = (stableId: string, prompt: string) => ({ stableId, type: "short_text", prompt, required: false, options: [] });
  const questions = [
    { ...text(q.needsHelp, "Do you need help at home?"), type: "yes_no" },
    { ...text(q.whatHelp, "What kind?"), showIf: { mode: "all", conditions: [{ questionId: q.needsHelp, op: "eq", value: "yes" }] } },
    text(q.programs, "Any other program?"),
    text(q.successes, "What's going well?"),
    text(q.strengths, "Your family's strengths?"),
  ];
  expect((await director.put(`/api/assessment-versions/${form.draftVersionId}/questions`, { questions })).status).toBe(200);
  expect((await director.post(`/api/assessment-versions/${form.draftVersionId}/publish`)).status).toBe(200);
  formId = form.id;
  await everyTopic();
});
afterAll(async () => {
  // Files share a database: the next one starts with nothing chosen.
  await db.update(complianceSources).set({ removedAt: new Date(), removedById: adminId });
  await retireIntakeForms(db);
  await app?.close();
});

type Ids = Awaited<ReturnType<typeof admit>>;
const client = (startDate = isoDaysAgo(80), workerId = chwId) => admit(db, { workerId, actorId: directorId, startDate, payer: "kaiser" });
const one = async (participantId: string, as = chw): Promise<ReportClient> => {
  const res = await as.get(`/api/participants/${participantId}/compliance`);
  expect(res.status).toBe(200);
  return (res.body as ComplianceReport).clients[0]!;
};
const results = (c: ReportClient, ...nos: number[]) => Object.fromEntries(nos.map((no) => [no, c.checks[no]!.result]));
const ok = (res: { status: number; body: unknown }) => {
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as { id: string };
};
async function fillIn(c: Ids, answers: Record<string, string>, completedOn = isoDaysAgo(65)) {
  const a = ok(await chw.post(`/api/participants/${c.participantId}/assessments`, { formId, mode: "with_staff" }));
  ok(await chw.patch(`/api/assessments/${a.id}/answers`, { answers }));
  ok(await chw.post(`/api/assessments/${a.id}/complete`));
  await db.update(assessments).set({ completedAt: new Date(`${completedOn}T20:00:00Z`) }).where(eq(assessments.id, a.id));
  return a.id;
}
const enroll = async (c: Ids, extra: Record<string, unknown> = {}) =>
  ok(await director.post(`/api/participants/${c.participantId}/ecm-enrollments`, { contractId, enrollmentDate: isoDaysAgo(70), ...extra }));
async function planReferral(c: Ids, extra: Record<string, unknown> = {}) {
  const r = ok(
    await director.post("/api/incoming-referrals", {
      receivedDate: isoDaysAgo(80), receivedTime: "09:00", sourceType: "health_plan", firstName: unique("R"), lastName: unique("I"), reason: "ECM",
      planReferralDate: isoDaysAgo(83), planAssignedDate: isoDaysAgo(81), ...extra,
    }),
  );
  ok(await director.post(`/api/incoming-referrals/${r.id}/link`, { participantId: c.participantId }));
  return r.id;
}

describe("a client's record", () => {
  it("meets every question it can, once everything is on it", async () => {
    const c = await client();
    const referralId = await planReferral(c);
    ok(await chw.post(`/api/participants/${c.participantId}/referrals-in/${referralId}/outreach`, { attemptedDate: isoDaysAgo(79), attemptedTime: "10:00", method: "phone", reached: true }));
    await enroll(c, { population: "homelessness", planNotifiedOn: isoDaysAgo(60) });
    const plan = ok(await chw.post("/api/care-plans", { ...c, goals: "Stable housing." }));
    const goal = ok(await chw.post(`/api/care-plans/${plan.id}/goals`, { title: "See a doctor" }));
    ok(await chw.patch(`/api/care-plans/${plan.id}/coverage`, Object.fromEntries(COVERAGE_ITEMS.map((k) => [k, "yes"]))));
    ok(await chw.post(`/api/care-plans/${plan.id}/shares`, { sharedOn: isoDaysAgo(1), recipients: ["health_plan"] }));
    ok(await chw.post(`/api/care-plans/${plan.id}/submit`));
    ok(await director.post(`/api/care-plans/${plan.id}/approve`));
    ok(
      await chw.post("/api/notes", {
        ...c, contactResult: "contacted", body: "Conference.", goalId: goal.id,
        contactDetails: { time: "14:00", method: "in_person", activities: ["case_conference", "provider_contact", "health_coaching"], attendees: "Dr. Lee" },
      }),
    );
    await fillIn(c, { [q.needsHelp]: "yes", [q.whatHelp]: "Meals", [q.programs]: "No", [q.successes]: "Walking", [q.strengths]: "Close family" });
    ok(await chw.patch(`/api/participants/${c.participantId}/details`, { primaryCareName: "Dr. Lee" }));
    const consent = ok(await chw.post("/api/consents", { participantId: c.participantId, type: "release_of_information", formName: "ROI", signedDate: isoDaysAgo(5) }));
    ok(await chw.post(`/api/participants/${c.participantId}/support-people`, { name: "Rosa", consentId: consent.id }));
    const out = ok(await chw.post("/api/referrals", { participantId: c.participantId, partnerName: "Agency", serviceType: serviceLabel }));
    ok(await chw.post(`/api/referrals/${out.id}/outcome`, { status: "accepted" }));
    ok(await chw.post(`/api/referrals/${out.id}/outcome`, { status: "completed" }));

    const mine = await one(c.participantId);
    // Approved today, 70 days after enrolling, and no referral out is old yet.
    const late: Record<number, string> = { 14: "not_met", 20: "na" };
    for (const question of REPORT_QUESTIONS) {
      const { result, why } = mine.checks[question.no]!;
      expect([question.no, result, result === "met" ? null : why]).toEqual([question.no, question.notChecked ? "not_checked" : (late[question.no] ?? "met"), result === "met" ? null : why]);
    }
    expect(mine).toMatchObject({ inEcm: true, payer: "kaiser", workerId: chwId });
    // A rule its setting changes, over the same record.
    ok(await admin.put("/api/admin/settings/ecm_reassessment_days", { value: 60 }));
    expect((await one(c.participantId)).checks[23]).toMatchObject({ result: "partly", why: `Reassessment was due ${isoDaysAgo(5)}` });
    ok(await admin.put("/api/admin/settings/ecm_reassessment_days", { value: 180 }));
  });

  it("names what's missing when nothing is on it", async () => {
    const c = await client();
    await enroll(c);
    await planReferral(c, { planAssignedDate: null });
    const mine = await one(c.participantId);
    const gaps = REPORT_QUESTIONS.filter((x) => mine.checks[x.no]!.result === "not_met").map((x) => x.no);
    expect(gaps).toEqual([2, 3, 5, 12, 13, 14, 16, 17, 18, 19, 23, 28, 34, 35, 36, ...[15, 21, 22, 24, 25, 26, 27, 29]].sort((a, b) => a - b));
    for (const no of gaps) expect(mine.checks[no]!.why).toBeTruthy();
  });

  it("doesn't take a question its form never asked as unanswered", async () => {
    const asked = await client();
    await enroll(asked);
    await fillIn(asked, { [q.needsHelp]: "yes" });
    expect(results(await one(asked.participantId), 16, 28)).toEqual({ 16: "partly", 28: "not_met" });
    // Needs no help, so "What kind?" was never shown.
    const no = await client();
    await enroll(no);
    await fillIn(no, { [q.needsHelp]: "no" });
    expect(results(await one(no.participantId), 16)).toEqual({ 16: "met" });
  });

  it("reads a question on the intake form too, by the rules that form went by", async () => {
    const ask = { programs: randomUUID(), kaiserOnly: randomUUID() };
    const question = (stableId: string, title: string, extra = {}) => ({ stableId, kind: "question", questionType: "short_text", title, required: false, options: [], signature: "none", ...extra });
    const made = ok(await admin.post("/api/intake-forms", { name: unique("Intake ") })) as unknown as { id: string; draftVersionId: string };
    const items = [
      question(ask.programs, "In another program?"),
      question(ask.kaiserOnly, "Which one?", { showIf: { mode: "all", conditions: [{ questionId: INTAKE_CORE_FIELDS.payer, op: "eq", value: "kaiser" }] } }),
    ];
    ok(await admin.put(`/api/intake-versions/${made.draftVersionId}/items`, { items }));
    ok(await admin.post(`/api/intake-versions/${made.draftVersionId}/publish`));
    const on = (questionId: string) => ({ intakeFormId: made.id, questionId });
    expect((await choose("other_programs", [on(ask.programs), on(ask.kaiserOnly)])).status).toBe(200);
    const after = async (payer: "kaiser" | "molina", answers: Record<string, string>) => {
      const c = await admit(db, { workerId: chwId, actorId: directorId, payer });
      ok(await chw.post(`/api/participants/${c.participantId}/intakes`, { versionId: made.draftVersionId, answers }));
      await enroll(c, { enrollmentDate: isoDaysAgo(5) });
      return (await one(c.participantId)).checks[22]!.result;
    };
    expect(await after("kaiser", { [ask.programs]: "Yes", [ask.kaiserOnly]: "A county one" })).toBe("met");
    // Asked of a Kaiser member and left blank; never asked of a Molina one.
    expect(await after("kaiser", { [ask.programs]: "Yes" })).not.toBe("met");
    expect(await after("molina", { [ask.programs]: "Yes" })).toBe("met");
    ok(await choose("other_programs", [{ formId, questionId: q.programs }]));
  });

  it("reads the forms chosen, completed, on this stay, and no others", async () => {
    const c = await client();
    await enroll(c);
    const started = ok(await chw.post(`/api/participants/${c.participantId}/assessments`, { formId, mode: "with_staff" }));
    ok(await chw.patch(`/api/assessments/${started.id}/answers`, { answers: { [q.successes]: "Walking" } }));
    expect(results(await one(c.participantId), 12, 28)).toEqual({ 12: "not_met", 28: "not_met" });
    ok(await chw.post(`/api/assessments/${started.id}/complete`));
    expect(results(await one(c.participantId), 28)).toEqual({ 28: "met" });
    ok(await chw.post(`/api/assessments/${started.id}/void`, { reason: "Wrong client" }));
    expect(results(await one(c.participantId), 28)).toEqual({ 28: "not_met" });
  });

  it("goes by the enrollment open today, and remembers one that ended", async () => {
    const c = await client();
    const e = await enroll(c);
    expect((await one(c.participantId)).inEcm).toBe(true);
    ok(await director.post(`/api/ecm-enrollments/${e.id}/disenroll`, { disenrollmentDate: isoDaysAgo(2), disenrollmentReason: "Moved plans" }));
    const left = await one(c.participantId);
    expect(left.inEcm).toBe(false);
    expect(left.checks[2]).toMatchObject({ result: "na", why: "Not enrolled in ECM" });
    expect(left.checks[22]!.result).toBe("not_met");
    ok(await director.patch(`/api/ecm-enrollments/${e.id}`, { endNotifiedOn: isoDaysAgo(1) }));
    expect((await one(c.participantId)).checks[22]!.result).toBe("partly");
  });

  it("forgets what was voided: an attempt, a goal, a share", async () => {
    const c = await client();
    await enroll(c);
    const referralId = await planReferral(c);
    const attempt = ok(await chw.post(`/api/participants/${c.participantId}/referrals-in/${referralId}/outreach`, { attemptedDate: isoDaysAgo(79), attemptedTime: "10:00", method: "phone", reached: true }));
    const plan = ok(await chw.post("/api/care-plans", { ...c, goals: "Stable housing." }));
    const share = ok(await chw.post(`/api/care-plans/${plan.id}/shares`, { sharedOn: isoDaysAgo(1), recipients: ["care_team"] }));
    const goal = ok(await chw.post(`/api/care-plans/${plan.id}/goals`, { title: "See a doctor" }));
    ok(await chw.post(`/api/care-plan-goals/${goal.id}/close`, { outcome: "met" }));
    expect(results(await one(c.participantId), 5, 15, 27)).toEqual({ 5: "met", 15: "met", 27: "met" });
    ok(await chw.post(`/api/referral-outreach/${attempt.id}/void`, { reason: "Wrong person" }));
    ok(await chw.post(`/api/care-plan-shares/${share.id}/void`, { reason: "Wrong plan" }));
    ok(await chw.post(`/api/care-plan-goals/${goal.id}/void`, { reason: "Mistake" }));
    expect(results(await one(c.participantId), 5, 15, 27)).toEqual({ 5: "not_met", 15: "not_met", 27: "not_met" });
  });

  it("reads an appointment and a ride as help given", async () => {
    const c = await client();
    await enroll(c);
    const before = (await one(c.participantId)).checks[26]!;
    expect(before.result).toBe("not_met");
    ok(await chw.post(`/api/participants/${c.participantId}/appointments`, { kind: "medical", appointmentDate: isoDaysAgo(1), withWhom: "Clinic" }));
    ok(await chw.post(`/api/participants/${c.participantId}/rides`, { kind: "shared_ride", rideDate: isoDaysAgo(1), fromAddress: "1 A St", toAddress: "2 B St", roundTrip: false, price: "10" }));
    const after = (await one(c.participantId)).checks[26]!;
    expect(after.result).toBe("partly");
    expect(after.why).not.toMatch(/scheduling|transportation/i);
  });
});

describe("who sees whose", () => {
  const ids = (res: { body: ComplianceReport }) => res.body.clients.map((c) => c.participantId);

  it("is for the roles that review the work, with every active client", async () => {
    const open = await client();
    const closed = await client();
    ok(await director.post(`/api/episodes/${closed.episodeId}/close`, { closureReason: "completed" }));
    for (const as of [qa, director]) {
      const res = await as.get("/api/compliance/report");
      expect(res.status).toBe(200);
      expect(ids(res)).toContain(open.participantId);
      expect(ids(res)).not.toContain(closed.participantId);
    }
    expect((await chw.get("/api/compliance/report")).status).toBe(403);
    // A closed case has nothing left to fix, and no report.
    expect((await chw.get(`/api/participants/${closed.participantId}/compliance`)).body).toMatchObject({ clients: [] });
  });

  it("shows somebody without read-all only their own clients", async () => {
    const lead = await staffWith(db, ["compliance.view", "participants.read.own", "notes.write"]);
    const as = await signIn(app, lead.email);
    const own = await client(isoDaysAgo(5), lead.id);
    await client();
    expect(ids(await as.get("/api/compliance/report"))).toEqual([own.participantId]);
  });

  it("shows a case manager their own client's, and nobody else's", async () => {
    const c = await client();
    expect((await one(c.participantId)).participantId).toBe(c.participantId);
    expect((await otherChw.get(`/api/participants/${c.participantId}/compliance`)).status).toBe(404);
  });
});

describe("the spreadsheet", () => {
  const download = (as: Client, filter: unknown = {}) => as.post("/api/compliance/report/export", filter);

  it("has all 37 questions in order, by client ID and never by name", async () => {
    const c = await client();
    const mine = await one(c.participantId);
    const res = await download(qa);
    expect(res.status).toBe(200);
    expect(res.headers["content-disposition"]).toContain(`compliance-report-${todayInOrg()}.csv`);
    const lines = (res.body as string).replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(lines).toHaveLength(38);
    expect(lines.slice(1).map((l) => Number(l.split(",")[0]!.replace(/"/g, "")))).toEqual(REPORT_QUESTIONS.map((x) => x.no));
    expect(lines[0]).toContain(mine.clientId);
    expect(res.body).not.toContain(mine.firstName);
    expect(res.body).not.toContain(mine.lastName);
    const [line] = (await db.select().from(auditLog).where(and(eq(auditLog.actorUserId, qaId), eq(auditLog.action, "compliance.report_exported"))).orderBy(auditLog.createdAt)).slice(-1);
    expect(line!.detail).toMatch(/^\d+ clients, as of 20/);
  });

  it("holds the filter that was on the page, and nobody out of reach", async () => {
    const worker = await staff(db, "community_health_worker");
    const c = await client(isoDaysAgo(5), worker.id);
    const header = (r: { body: string }) => r.body.trim().split("\r\n")[0]!;
    const { clientId } = await one(c.participantId, director);
    const filtered = header(await download(director, { worker: worker.id }));
    expect(filtered.endsWith(clientId) || filtered.endsWith(`"${clientId}"`)).toBe(true);
    expect(filtered.match(/NMBM-/g)).toHaveLength(1);
    expect((await download(director, { worker: "anyone" })).status).toBe(400);
    const narrow = await signIn(app, (await staffWith(db, ["compliance.view", "reports.export", "participants.read.own"])).email);
    expect(header(await download(narrow))).not.toContain("NMBM-");
  });

  it("takes both permissions: seeing the report, and taking files away", async () => {
    const viewer = await signIn(app, (await staffWith(db, ["compliance.view", "participants.read.all"])).email);
    const exporter = await signIn(app, (await staffWith(db, ["reports.export", "participants.read.all"])).email);
    expect((await viewer.get("/api/compliance/report")).status).toBe(200);
    expect((await download(viewer)).status).toBe(403);
    expect((await download(exporter)).status).toBe(403);
  });
});

describe("which forms answer which questions", () => {
  it("is an administrator's to say, from forms and services that exist", async () => {
    expect((await director.get("/api/compliance/setup")).status).toBe(403);
    expect((await choose("successes", [], director)).status).toBe(403);
    const setup = (await admin.get("/api/compliance/setup")).body;
    expect(setup.forms.find((f: { id: string }) => f.id === formId).questions.map((x: { id: string }) => x.id)).toEqual(Object.values(q));
    expect((await choose("hospital" as ReportTopic, [])).status).toBe(404);
    // Each topic takes its own kind of thing, and only one that's there.
    expect((await choose("ecm_assessment", [{ formId: randomUUID() }])).status).toBe(422);
    expect((await choose("ecm_assessment", [{ formId, questionId: q.successes }])).status).toBe(422);
    expect((await choose("successes", [{ formId }])).status).toBe(422);
    expect((await choose("successes", [{ formId, questionId: randomUUID() }])).status).toBe(422);
    expect((await choose("successes", [{ serviceId }])).status).toBe(422);
    expect((await choose("long_term_referral", [{ formId }])).status).toBe(422);
    expect((await admin.get("/api/compliance/setup")).body.sources).toEqual(setup.sources);
  });

  it("stops checking a topic with nothing chosen, says so, and keeps what was", async () => {
    const c = await client();
    await enroll(c);
    await fillIn(c, { [q.strengths]: "Close family" });
    expect((await one(c.participantId)).checks[35]!.result).toBe("met");
    expect((await choose("strengths", [])).status).toBe(200);
    expect((await one(c.participantId)).checks[35]!.result).toBe("not_checked");
    expect((await qa.get("/api/compliance/report")).body.notSetUp).toEqual(["strengths"]);
    const kept = await db.select().from(complianceSources).where(and(eq(complianceSources.topic, "strengths"), isNotNull(complianceSources.removedAt)));
    expect(kept).toMatchObject([{ questionId: q.strengths, removedById: adminId }]);
    expect((await choose("strengths", [{ formId, questionId: q.strengths }])).status).toBe(200);
    expect((await one(c.participantId)).checks[35]!.result).toBe("met");
    const trail = (await db.select().from(auditLog).where(eq(auditLog.action, "compliance.setup_changed"))).map((a) => a.detail);
    expect(trail).toContain("Strengths and needs: 0 added, 1 removed");
    // Saved again with nothing different: no line for it.
    await choose("strengths", [{ formId, questionId: q.strengths }]);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "compliance.setup_changed"))).toHaveLength(trail.length);
  });
});
