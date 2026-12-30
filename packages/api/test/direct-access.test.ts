import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { configListItems, consents, incomingReferrals, referralOutreach } from "@nmbm/db";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { orgTime, todayInOrg } from "@nmbm/shared";
import { startApp, signIn, client, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique, isoDaysAgo, backdateEpisodeEnd } from "./support/fixtures.js";

// Every request here is what somebody could type into the address bar or
// send with curl: a real session, the permission the route asks for, and
// the id of a client who isn't theirs. The UI never offers these; the
// server has to refuse them anyway.

let app: FastifyInstance;
let db: Db;
let director: Client;
let directorId: string;
let owner: Client;
let ownerId: string;
let outsider: Client;
// Client X: on the owner's caseload, with something of everything.
const x = {} as {
  templateId: string;
  participantId: string;
  episodeId: string;
  noteId: string;
  carePlanId: string;
  consentId: string;
  referralId: string;
  cohortId: string;
  enrollmentId: string;
  formId: string;
  assessmentId: string;
  documentId: string;
  authorizationId: string;
  depositAuthorizationId: string;
  housingStatusId: string;
  housingServiceId: string;
  tenancyId: string;
  depositId: string;
  tagItemId: string;
  participantTagId: string;
  appointmentId: string;
  rideId: string;
  assistanceId: string;
  referralInId: string;
  outreachId: string;
  shareId: string;
  supportPersonId: string;
  ecmEnrollmentId: string;
};

const anAppointment = { kind: "medical", appointmentDate: isoDaysAgo(1), withWhom: "Clinic" };
const aRide = { kind: "shared_ride", rideDate: isoDaysAgo(1), fromAddress: "1 A St", toAddress: "2 B St", roundTrip: false, price: "10" };
const anAttempt = () => ({ attemptedDate: isoDaysAgo(0), attemptedTime: orgTime(new Date()), method: "phone", reached: false });
const aShare = () => ({ sharedOn: isoDaysAgo(1), recipients: ["care_team"] });
const somePayment = { kind: "food", givenDate: isoDaysAgo(1), amount: "20", paidTo: "Grocer", method: "card" };

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  const o = await staff(db, "community_health_worker");
  ownerId = o.id;
  owner = await signIn(app, o.email);
  outsider = await signIn(app, (await staff(db, "community_health_worker")).email);

  Object.assign(x, await admit(db, { workerId: ownerId, actorId: directorId }));
  const ids = { participantId: x.participantId, episodeId: x.episodeId, templateId: x.templateId };
  x.noteId = (await owner.post("/api/notes", { ...ids, contactResult: "contacted", body: "Visit." })).body.note.id;
  x.carePlanId = (await owner.post("/api/care-plans", { ...ids, goals: "Housing." })).body.id;
  await owner.post(`/api/care-plans/${x.carePlanId}/submit`);
  x.consentId = (
    await owner.post("/api/consents", { participantId: x.participantId, type: "release_of_information", formName: "ROI", signedDate: isoDaysAgo(5) })
  ).body.id;
  x.referralId = (await owner.post("/api/referrals", { participantId: x.participantId, partnerName: "Food bank", serviceType: "Food" })).body.id;
  const program = await director.post("/api/programs", { name: unique("Program ") });
  x.cohortId = (await director.post("/api/cohorts", { programId: program.body.id, name: unique("Cohort "), startDate: isoDaysAgo(3) })).body.id;
  x.enrollmentId = (await director.post(`/api/cohorts/${x.cohortId}/enrollments`, { participantId: x.participantId })).body.id;
  const form = await director.post("/api/assessment-forms", { name: unique("Form ") });
  const questions = [{ stableId: randomUUID(), type: "short_text", prompt: "How are you?", required: false, options: [] }];
  await director.put(`/api/assessment-versions/${form.body.draftVersionId}/questions`, { questions });
  await director.post(`/api/assessment-versions/${form.body.draftVersionId}/publish`);
  x.formId = form.body.id;
  x.assessmentId = (await owner.post(`/api/participants/${x.participantId}/assessments`, { formId: x.formId, mode: "with_staff" })).body.id;
  x.documentId = (
    await owner.post(`/api/participants/${x.participantId}/documents`, { filename: "id.pdf", contentType: "application/pdf", sizeBytes: 10, description: "ID" })
  ).body.documentId;
  // Housing, on the same client.
  const approve = async (service: string, extra: Record<string, unknown> = {}) => {
    const id = (await director.post(`/api/participants/${x.participantId}/cs-authorizations`, { service, requestedDate: isoDaysAgo(5) })).body.id;
    await director.post(`/api/cs-authorizations/${id}/decision`, {
      decision: "approved", decisionDate: isoDaysAgo(4), authorizationNumber: unique("A"), startDate: isoDaysAgo(4), endDate: isoDaysAgo(-60), ...extra,
    });
    return id as string;
  };
  x.authorizationId = await approve("housing_transition_navigation");
  x.depositAuthorizationId = await approve("housing_deposits", { amountAuthorized: "1000" });
  x.housingStatusId = (await owner.post(`/api/participants/${x.participantId}/housing-statuses`, { situation: "emergency_shelter", effectiveDate: isoDaysAgo(3) })).body.id;
  x.housingServiceId = (
    await owner.post(`/api/participants/${x.participantId}/housing-services`, {
      authorizationId: x.authorizationId, serviceDate: isoDaysAgo(2), minutes: 30, activity: "housing_search", contactMethod: "phone", note: "x",
    })
  ).body.service.id;
  x.tenancyId = (
    await owner.post(`/api/participants/${x.participantId}/tenancies`, {
      moveInDate: isoDaysAgo(1), addressLine1: "1 A St", city: "Long Beach", state: "CA", postalCode: "90802", subsidy: "none",
    })
  ).body.id;
  x.depositId = (
    await owner.post(`/api/participants/${x.participantId}/housing-deposits`, {
      authorizationId: x.depositAuthorizationId, purpose: "security_deposit", payee: "Landlord", amount: "500",
    })
  ).body.id;
  // A client tag from Settings, put on the client by their own worker.
  [{ id: x.tagItemId }] = await db
    .insert(configListItems)
    .values({ listKey: "client_tags", label: unique("Contract "), createdById: directorId })
    .returning({ id: configListItems.id });
  x.participantTagId = (await owner.post(`/api/participants/${x.participantId}/tags`, { tagId: x.tagItemId })).body.id;
  // A plan's referral behind the stay, with an attempt the owner logged.
  const received = new Date(Date.now() - 3 * 3_600_000);
  x.referralInId = (
    await director.post("/api/incoming-referrals", {
      receivedDate: todayInOrg(received), receivedTime: orgTime(received), sourceType: "health_plan",
      firstName: unique("R"), lastName: unique("I"), reason: "ECM",
    })
  ).body.id;
  await director.post(`/api/incoming-referrals/${x.referralInId}/link`, { participantId: x.participantId });
  x.outreachId = (await owner.post(`/api/participants/${x.participantId}/referrals-in/${x.referralInId}/outreach`, anAttempt())).body.id;
  x.appointmentId = (await owner.post(`/api/participants/${x.participantId}/appointments`, anAppointment)).body.id;
  x.rideId = (await owner.post(`/api/participants/${x.participantId}/rides`, aRide)).body.id;
  x.assistanceId = (await owner.post(`/api/participants/${x.participantId}/financial-assistance`, somePayment)).body.id;
  x.shareId = (await owner.post(`/api/care-plans/${x.carePlanId}/shares`, aShare())).body.id;
  x.supportPersonId = (await owner.post(`/api/participants/${x.participantId}/support-people`, { name: "Rosa" })).body.id;
  const biller = await signIn(app, (await staff(db, "billing_coordinator")).email);
  const contractId = (await biller.post("/api/billing/contracts", { name: unique("ECM "), payer: "kaiser", invoicePayerName: "Kaiser" })).body.id;
  x.ecmEnrollmentId = (await director.post(`/api/participants/${x.participantId}/ecm-enrollments`, { contractId, enrollmentDate: isoDaysAgo(3) })).body.id;
  for (const id of Object.values(x)) expect(id).toBeTruthy();
});
afterAll(async () => app?.close());

// Out of reach is answered as missing: always a 404.
const refused = (status: number) => expect(status).toBe(404);

describe("another case manager, holding the same permissions", () => {
  it("can't read the record or anything on it", async () => {
    const p = x.participantId;
    for (const url of [
      `/api/participants/${p}`,
      `/api/participants/${p}/documents`,
      `/api/participants/${p}/assessments`,
      `/api/enrollments/${x.enrollmentId}/participation`,
    ]) {
      refused((await outsider.get(url)).status);
    }
    const search = (await outsider.get(`/api/participants/search?dob=1980-01-01`)).body as { id: string }[];
    expect(search.map((r) => r.id)).not.toContain(p);
  });

  it("can't write anything onto it", async () => {
    const p = x.participantId;
    const ids = { participantId: p, episodeId: x.episodeId };
    const attempts = [
      outsider.post("/api/notes", { ...ids, contactResult: "no_contact", body: "x" }),
      outsider.post("/api/care-plans", { ...ids, goals: "x" }),
      outsider.patch(`/api/care-plans/${x.carePlanId}`, { goals: "x" }),
      outsider.post(`/api/care-plans/${x.carePlanId}/submit`),
      outsider.post("/api/consents", { participantId: p, type: "general_services", formName: "x", signedDate: isoDaysAgo(1) }),
      outsider.post(`/api/consents/${x.consentId}/revoke`, { reason: "x" }),
      outsider.post("/api/referrals", { participantId: p, partnerName: "x", serviceType: "x" }),
      outsider.post(`/api/referrals/${x.referralId}/outcome`, { status: "declined" }),
      outsider.patch(`/api/participants/${p}/details`, { phone: "5625550100" }),
      outsider.post(`/api/participants/${p}/documents`, { filename: "x.pdf", contentType: "application/pdf", sizeBytes: 10, description: "x" }),
      outsider.post(`/api/participants/${p}/assessment-links`, { formId: p }),
      outsider.post(`/api/participants/${p}/kiosk-sessions`, { formId: p }),
    ];
    for (const res of await Promise.all(attempts)) refused(res.status);

    // And nothing changed.
    const [consent] = await db.select().from(consents).where(eq(consents.id, x.consentId));
    expect(consent.revokedAt).toBeNull();
    const record = (await owner.get(`/api/participants/${p}`)).body;
    expect(record.notes).toHaveLength(1);
    expect(record.details.phone).toBeNull();
    expect(record.carePlanStatus).toBe("pending_review");
  });
});

describe("a permission doesn't widen whose records it reaches", () => {
  // Each of these holds the permission a route asks for, but sees only
  // their own caseload — the shape of a role NMBM might add.
  const narrow = async (codes: Parameters<typeof staffWith>[1]) => {
    const user = await staffWith(db, [...codes, "participants.read.own"]);
    return signIn(app, user.email);
  };

  it("keeps note and care plan reviewers to the records they can see", async () => {
    const reviewer = await narrow(["notes.approve", "care_plans.approve"]);
    expect(((await reviewer.get("/api/notes/awaiting-review")).body as { id: string }[]).map((n) => n.id)).not.toContain(x.noteId);
    expect(((await reviewer.get("/api/care-plans/awaiting-review")).body as { id: string }[]).map((n) => n.id)).not.toContain(x.carePlanId);
    expect(((await reviewer.get("/api/dashboard")).body.awaitingReview as { id: string }[]).map((n) => n.id)).not.toContain(x.carePlanId);
    refused((await reviewer.post(`/api/notes/${x.noteId}/approve`)).status);
    refused((await reviewer.post(`/api/notes/${x.noteId}/return`, { reviewNote: "x" })).status);
    refused((await reviewer.post(`/api/care-plans/${x.carePlanId}/approve`)).status);
    refused((await reviewer.post(`/api/care-plans/${x.carePlanId}/return`, { reviewNote: "x" })).status);
    // The ones who can see it still can.
    expect(((await director.get("/api/notes/awaiting-review")).body as { id: string }[]).map((n) => n.id)).toContain(x.noteId);
  });

  it("can't reassign somebody else's client to themselves, close their case, withdraw them or export them", async () => {
    const assigner = await narrow(["participants.assign", "notes.write"]);
    refused((await assigner.post(`/api/participants/${x.participantId}/assignment`, { workerId: ownerId })).status);
    refused((await assigner.put(`/api/participants/${x.participantId}/secondary-assignment`, { workerId: ownerId })).status);
    const closer = await narrow(["episodes.write"]);
    refused((await closer.post(`/api/episodes/${x.episodeId}/close`, { closureReason: "completed" })).status);
    const manager = await narrow(["programs.manage"]);
    refused((await manager.post(`/api/enrollments/${x.enrollmentId}/withdraw`, { reason: "x" })).status);
    const exporter = await narrow(["records.export"]);
    refused((await exporter.post(`/api/participants/${x.participantId}/record-export`, { purpose: "participant_request" })).status);
    expect((await owner.get(`/api/participants/${x.participantId}`)).body.episodeStatus).toBe("open");
  });

  it("shows a class roster in full only to people who run classes", async () => {
    // Can hold a caseload, but doesn't take attendance or set up classes.
    const readerUser = await staffWith(db, ["participants.read.own", "notes.write"]);
    const reader = await signIn(app, readerUser.email);
    const own = await admit(db, { workerId: readerUser.id, actorId: directorId });
    expect((await director.post(`/api/cohorts/${x.cohortId}/enrollments`, { participantId: own.participantId })).status).toBe(201);
    const roster = (await reader.get(`/api/cohorts/${x.cohortId}`)).body;
    expect(roster.roster.map((r: { participantId: string }) => r.participantId)).toEqual([own.participantId]);
    const ownEnrollment = roster.roster[0].enrollmentId;
    expect((roster.marks as { enrollmentId: string }[]).every((m) => m.enrollmentId === ownEnrollment)).toBe(true);
    const facilitator = await signIn(app, (await staff(db, "health_education_prevention_specialist")).email);
    const full = (await facilitator.get(`/api/cohorts/${x.cohortId}`)).body.roster as { participantId: string }[];
    expect(full.map((r) => r.participantId)).toContain(x.participantId);
  });

  it("keeps the follow-up queue to the closed records the caller can see", async () => {
    const z = await admit(db, { workerId: ownerId, actorId: directorId, startDate: isoDaysAgo(200) });
    expect((await director.post(`/api/episodes/${z.episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    await backdateEpisodeEnd(db, z.episodeId, isoDaysAgo(100));
    const caller = await narrow(["follow_ups.record"]);
    const queue = (await caller.get("/api/follow-ups")).body;
    const everyone = [...queue.overdue, ...queue.due, ...queue.upcoming] as { participantId: string }[];
    expect(everyone.map((r) => r.participantId)).not.toContain(z.participantId);
    refused((await caller.post("/api/follow-ups", { episodeId: z.episodeId, milestoneMonths: 3, outcome: "no_answer" })).status);
    // QA, who sees every record, has it.
    const qa = await signIn(app, (await staff(db, "quality_assurance_coordinator")).email);
    const qaQueue = (await qa.get("/api/follow-ups")).body;
    expect([...qaQueue.overdue, ...qaQueue.due].map((r: { participantId: string }) => r.participantId)).toContain(z.participantId);
  });
});

describe("requests that don't come from the app", () => {
  it("refuses a change sent from another site's page, and allows the app's own", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/notes/${x.noteId}/approve`,
      headers: { cookie: director.cookie!, origin: "https://evil.example" },
    });
    expect(res.statusCode).toBe(403);
    expect((await db.select().from(consents).where(eq(consents.id, x.consentId)))[0].revokedAt).toBeNull();
    const nullOrigin = await app.inject({
      method: "POST",
      url: `/api/consents/${x.consentId}/revoke`,
      payload: { reason: "x" },
      headers: { cookie: owner.cookie!, origin: "null" },
    });
    expect(nullOrigin.statusCode).toBe(403);
    const sameSite = await app.inject({
      method: "POST",
      url: "/api/feedback",
      payload: { category: "question", subject: "x", description: "x" },
      headers: { cookie: owner.cookie!, origin: "http://localhost", host: "localhost" },
    });
    expect(sameSite.statusCode).toBe(201);
    // The port is part of what makes a site: the app's own in development,
    // and somebody else's page on another port of the same machine.
    const onPort = (origin: string) =>
      app.inject({
        method: "POST",
        url: "/api/feedback",
        payload: { category: "question", subject: "x", description: "x" },
        headers: { cookie: owner.cookie!, origin, host: "localhost:5173" },
      });
    expect((await onPort("http://localhost:5173")).statusCode).toBe(201);
    expect((await onPort("http://localhost:9999")).statusCode).toBe(403);
    // Reads aren't affected: a link from elsewhere still opens the app.
    const read = await app.inject({ method: "GET", url: "/api/me", headers: { cookie: owner.cookie!, origin: "https://evil.example" } });
    expect(read.statusCode).toBe(200);
  });

  it("answers a malformed parameter with a 400 or 404, never a server error", async () => {
    const admin = await signIn(app, (await staff(db, "system_administrator")).email);
    expect((await admin.get("/api/admin/audit?limit=abc")).status).toBe(400);
    expect((await admin.get("/api/admin/audit?limit=-1")).status).toBe(400);
    expect((await director.get("/api/incoming-referrals?view=everything")).status).toBe(400);
    expect((await director.get("/api/participants?status=deleted")).status).toBe(400);
    expect((await director.get("/api/assessments/1%20or%201=1")).status).toBe(404);
  });

  it("refuses everything to somebody not signed in", async () => {
    const anon = client(app);
    for (const url of [`/api/participants/${x.participantId}`, "/api/participants", "/api/notes/awaiting-review", `/api/cohorts/${x.cohortId}`]) {
      expect((await anon.get(url)).status).toBe(401);
    }
    expect((await anon.post(`/api/consents/${x.consentId}/revoke`, { reason: "x" })).status).toBe(401);
  });
});

describe("an id out of reach answers exactly as an id that doesn't exist", () => {
  // Each request is sent twice by somebody holding the permission it
  // needs: once with the real id of a record that isn't theirs, once with
  // an id that names nothing. If the two answers differed in any way —
  // status, words — the difference would say the record exists.
  type Probe = { as: () => Promise<Client>; method: "get" | "post" | "patch" | "put"; url: (id: string) => string; body?: (id: string) => unknown };
  const asOutsider = async () => outsider;
  const narrow = (codes: Parameters<typeof staffWith>[1]) => async () =>
    signIn(app, (await staffWith(db, [...codes, "participants.read.own"])).email);

  const probes: Record<string, Probe & { id: () => string }> = {
    "open a record": { as: asOutsider, method: "get", id: () => x.participantId, url: (id) => `/api/participants/${id}` },
    "list its documents": { as: asOutsider, method: "get", id: () => x.participantId, url: (id) => `/api/participants/${id}/documents` },
    "list its forms": { as: asOutsider, method: "get", id: () => x.participantId, url: (id) => `/api/participants/${id}/assessments` },
    "change its details": { as: asOutsider, method: "patch", id: () => x.participantId, url: (id) => `/api/participants/${id}/details`, body: () => ({ city: "x" }) },
    "upload to it": {
      as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/documents`,
      body: () => ({ filename: "x.pdf", contentType: "application/pdf", sizeBytes: 10, description: "x" }),
    },
    "start a form on it": {
      as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/assessments`,
      body: () => ({ formId: x.formId, mode: "with_staff" }),
    },
    "send it a form": { as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/assessment-links`, body: () => ({ formId: x.formId }) },
    "write a note": {
      as: asOutsider, method: "post", id: () => x.participantId, url: () => "/api/notes",
      body: (id) => ({ participantId: id, episodeId: x.episodeId, contactResult: "contacted", body: "x" }),
    },
    "write a care plan": { as: asOutsider, method: "post", id: () => x.participantId, url: () => "/api/care-plans", body: (id) => ({ participantId: id, episodeId: x.episodeId, goals: "x" }) },
    "record a consent": {
      as: asOutsider, method: "post", id: () => x.participantId, url: () => "/api/consents",
      body: (id) => ({ participantId: id, type: "general_services", formName: "x", signedDate: isoDaysAgo(1) }),
    },
    "refer out": { as: asOutsider, method: "post", id: () => x.participantId, url: () => "/api/referrals", body: (id) => ({ participantId: id, partnerName: "x", serviceType: "x" }) },
    "revise a note": { as: asOutsider, method: "patch", id: () => x.noteId, url: (id) => `/api/notes/${id}`, body: () => ({ body: "x" }) },
    "edit a care plan": { as: asOutsider, method: "patch", id: () => x.carePlanId, url: (id) => `/api/care-plans/${id}`, body: () => ({ goals: "x" }) },
    "submit a care plan": { as: asOutsider, method: "post", id: () => x.carePlanId, url: (id) => `/api/care-plans/${id}/submit` },
    "revoke a consent": { as: asOutsider, method: "post", id: () => x.consentId, url: (id) => `/api/consents/${id}/revoke`, body: () => ({ reason: "x" }) },
    "record a referral outcome": { as: asOutsider, method: "post", id: () => x.referralId, url: (id) => `/api/referrals/${id}/outcome`, body: () => ({ status: "declined" }) },
    "read a participation record": { as: asOutsider, method: "get", id: () => x.enrollmentId, url: (id) => `/api/enrollments/${id}/participation` },
    "open a form": { as: asOutsider, method: "get", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}` },
    "answer a form": { as: asOutsider, method: "patch", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}/answers`, body: () => ({ answers: {} }) },
    "complete a form": { as: asOutsider, method: "post", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}/complete` },
    "put a file on a form": {
      as: asOutsider, method: "post", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}/files`,
      body: () => ({ itemId: randomUUID(), filename: "x.pdf", contentType: "application/pdf", sizeBytes: 10 }),
    },
    "confirm a form's file": { as: asOutsider, method: "post", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}/files/${x.documentId}/confirm` },
    "take a file off a form": { as: asOutsider, method: "post", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}/files/${x.documentId}/remove` },
    "void a form": { as: asOutsider, method: "post", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}/void`, body: () => ({ reason: "x" }) },
    "replace a form's link": { as: asOutsider, method: "post", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}/link` },
    "withdraw a form's link": { as: asOutsider, method: "post", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}/link/revoke` },
    "put a form on the kiosk": { as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/kiosk-sessions`, body: () => ({ formId: x.formId }) },
    "make a new kiosk code": { as: asOutsider, method: "post", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}/kiosk` },
    "end a kiosk session": { as: asOutsider, method: "post", id: () => x.assessmentId, url: (id) => `/api/assessments/${id}/kiosk/end` },
    "confirm an upload": { as: asOutsider, method: "post", id: () => x.documentId, url: (id) => `/api/documents/${id}/confirm` },
    "open a document": { as: asOutsider, method: "get", id: () => x.documentId, url: (id) => `/api/documents/${id}/file` },
    "void a document": { as: asOutsider, method: "post", id: () => x.documentId, url: (id) => `/api/documents/${id}/void`, body: () => ({ reason: "x" }) },
    "approve a note": { as: narrow(["notes.approve"]), method: "post", id: () => x.noteId, url: (id) => `/api/notes/${id}/approve` },
    "return a note": { as: narrow(["notes.approve"]), method: "post", id: () => x.noteId, url: (id) => `/api/notes/${id}/return`, body: () => ({ reviewNote: "x" }) },
    "approve a care plan": { as: narrow(["care_plans.approve"]), method: "post", id: () => x.carePlanId, url: (id) => `/api/care-plans/${id}/approve` },
    "return a care plan": {
      as: narrow(["care_plans.approve"]), method: "post", id: () => x.carePlanId, url: (id) => `/api/care-plans/${id}/return`, body: () => ({ reviewNote: "x" }),
    },
    "reassign a client": {
      as: narrow(["participants.assign", "notes.write"]), method: "post", id: () => x.participantId,
      url: (id) => `/api/participants/${id}/assignment`, body: () => ({ workerId: ownerId }),
    },
    "name a secondary case manager": {
      as: narrow(["participants.assign", "notes.write"]), method: "put", id: () => x.participantId,
      url: (id) => `/api/participants/${id}/secondary-assignment`, body: () => ({ workerId: ownerId }),
    },
    "close a stay": { as: narrow(["episodes.write"]), method: "post", id: () => x.episodeId, url: (id) => `/api/episodes/${id}/close`, body: () => ({ closureReason: "completed" }) },
    "record a Molina letter": { as: narrow(["episodes.write"]), method: "post", id: () => x.episodeId, url: (id) => `/api/episodes/${id}/disenrollment-letter` },
    "readmit": {
      as: narrow(["episodes.write", "notes.write"]), method: "post", id: () => x.participantId, url: () => "/api/episodes",
      body: (id) => ({ participantId: id, startDate: isoDaysAgo(0), assignedWorkerId: ownerId }),
    },
    "enroll in a class": {
      as: narrow(["programs.manage"]), method: "post", id: () => x.participantId, url: () => `/api/cohorts/${x.cohortId}/enrollments`,
      body: (id) => ({ participantId: id }),
    },
    "withdraw from a class": { as: narrow(["programs.manage"]), method: "post", id: () => x.enrollmentId, url: (id) => `/api/enrollments/${id}/withdraw`, body: () => ({ reason: "x" }) },
    "export a record": {
      as: narrow(["records.export"]), method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/record-export`,
      body: () => ({ purpose: "participant_request" }),
    },
    "record a follow-up call": {
      as: narrow(["follow_ups.record"]), method: "post", id: () => x.episodeId, url: () => "/api/follow-ups",
      body: (id) => ({ episodeId: id, milestoneMonths: 3, outcome: "no_answer" }),
    },
    "tag a client": { as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/tags`, body: () => ({ tagId: x.tagItemId }) },
    "change a tag's dates": { as: asOutsider, method: "patch", id: () => x.participantTagId, url: (id) => `/api/participant-tags/${id}`, body: () => ({ endsOn: isoDaysAgo(0) }) },
    "remove a tag": { as: asOutsider, method: "post", id: () => x.participantTagId, url: (id) => `/api/participant-tags/${id}/remove` },
    "read housing": { as: asOutsider, method: "get", id: () => x.participantId, url: (id) => `/api/participants/${id}/housing` },
    "record a housing situation": {
      as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/housing-statuses`,
      body: () => ({ situation: "unsheltered", effectiveDate: isoDaysAgo(1) }),
    },
    "void a housing situation": { as: asOutsider, method: "post", id: () => x.housingStatusId, url: (id) => `/api/housing-statuses/${id}/void`, body: () => ({ reason: "x" }) },
    "log housing work": {
      as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/housing-services`,
      body: () => ({ authorizationId: x.authorizationId, serviceDate: isoDaysAgo(1), minutes: 10, activity: "other", contactMethod: "phone", note: "x" }),
    },
    "void housing work": { as: asOutsider, method: "post", id: () => x.housingServiceId, url: (id) => `/api/housing-services/${id}/void`, body: () => ({ reason: "x" }) },
    "record a move-in": {
      as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/tenancies`,
      body: () => ({ moveInDate: isoDaysAgo(1), addressLine1: "x", city: "x", state: "CA", postalCode: "90802", subsidy: "none" }),
    },
    "record a move-out": { as: asOutsider, method: "post", id: () => x.tenancyId, url: (id) => `/api/tenancies/${id}/move-out`, body: () => ({ moveOutDate: isoDaysAgo(0), reason: "x" }) },
    "void a tenancy": { as: asOutsider, method: "post", id: () => x.tenancyId, url: (id) => `/api/tenancies/${id}/void`, body: () => ({ reason: "x" }) },
    "ask for a deposit": {
      as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/housing-deposits`,
      body: () => ({ authorizationId: x.depositAuthorizationId, purpose: "other", payee: "x", amount: "1" }),
    },
    "void a deposit": { as: asOutsider, method: "post", id: () => x.depositId, url: (id) => `/api/housing-deposits/${id}/void`, body: () => ({ reason: "x" }) },
    "record an authorization": {
      as: narrow(["housing.authorizations"]), method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/cs-authorizations`,
      body: () => ({ service: "housing_deposits", requestedDate: isoDaysAgo(1) }),
    },
    "decide an authorization": {
      as: narrow(["housing.authorizations"]), method: "post", id: () => x.authorizationId, url: (id) => `/api/cs-authorizations/${id}/decision`,
      body: () => ({ decision: "denied", decisionDate: isoDaysAgo(0), note: "x" }),
    },
    "end an authorization": {
      as: narrow(["housing.authorizations"]), method: "post", id: () => x.authorizationId, url: (id) => `/api/cs-authorizations/${id}/end`,
      body: () => ({ endedDate: isoDaysAgo(0), reason: "x" }),
    },
    "void an authorization": { as: narrow(["housing.authorizations"]), method: "post", id: () => x.authorizationId, url: (id) => `/api/cs-authorizations/${id}/void`, body: () => ({ reason: "x" }) },
    "approve a deposit": { as: narrow(["housing.deposits.approve"]), method: "post", id: () => x.depositId, url: (id) => `/api/housing-deposits/${id}/decision`, body: () => ({ decision: "approved" }) },
    "pay a deposit": {
      as: narrow(["housing.deposits.approve"]), method: "post", id: () => x.depositId, url: (id) => `/api/housing-deposits/${id}/paid`,
      body: () => ({ paidDate: isoDaysAgo(0), paymentReference: "x" }),
    },
    "read appointments": { as: asOutsider, method: "get", id: () => x.participantId, url: (id) => `/api/participants/${id}/appointments` },
    "add an appointment": { as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/appointments`, body: () => anAppointment },
    "change an appointment": { as: asOutsider, method: "patch", id: () => x.appointmentId, url: (id) => `/api/appointments/${id}`, body: () => ({ note: "x" }) },
    "record what came of an appointment": { as: asOutsider, method: "post", id: () => x.appointmentId, url: (id) => `/api/appointments/${id}/outcome`, body: () => ({ outcome: "canceled" }) },
    "void an appointment": { as: asOutsider, method: "post", id: () => x.appointmentId, url: (id) => `/api/appointments/${id}/void`, body: () => ({ reason: "x" }) },
    "read rides": { as: asOutsider, method: "get", id: () => x.participantId, url: (id) => `/api/participants/${id}/rides` },
    "add a ride": { as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/rides`, body: () => aRide },
    "change a ride": { as: asOutsider, method: "patch", id: () => x.rideId, url: (id) => `/api/rides/${id}`, body: () => ({ note: "x" }) },
    "record what came of a ride": { as: asOutsider, method: "post", id: () => x.rideId, url: (id) => `/api/rides/${id}/outcome`, body: () => ({ outcome: "canceled" }) },
    "void a ride": { as: asOutsider, method: "post", id: () => x.rideId, url: (id) => `/api/rides/${id}/void`, body: () => ({ reason: "x" }) },
    "read financial assistance": { as: asOutsider, method: "get", id: () => x.participantId, url: (id) => `/api/participants/${id}/financial-assistance` },
    "add financial assistance": { as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/financial-assistance`, body: () => somePayment },
    "change financial assistance": { as: asOutsider, method: "patch", id: () => x.assistanceId, url: (id) => `/api/financial-assistance/${id}`, body: () => ({ note: "x" }) },
    "void financial assistance": { as: asOutsider, method: "post", id: () => x.assistanceId, url: (id) => `/api/financial-assistance/${id}/void`, body: () => ({ reason: "x" }) },
    "log an attempt to reach them": {
      as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/referrals-in/${x.referralInId}/outreach`, body: anAttempt,
    },
    "say why outreach was late": {
      as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/referrals-in/${x.referralInId}/late-reason`, body: () => ({ lateReason: "x" }),
    },
    "void an attempt": { as: asOutsider, method: "post", id: () => x.outreachId, url: (id) => `/api/referral-outreach/${id}/void`, body: () => ({ reason: "x" }) },
    "read its compliance report": { as: asOutsider, method: "get", id: () => x.participantId, url: (id) => `/api/participants/${id}/compliance` },
    "mark what a care plan covers": { as: asOutsider, method: "patch", id: () => x.carePlanId, url: (id) => `/api/care-plans/${id}/coverage`, body: () => ({ oral_health: "yes" }) },
    "record a care plan as shared": { as: asOutsider, method: "post", id: () => x.carePlanId, url: (id) => `/api/care-plans/${id}/shares`, body: aShare },
    "void a care plan share": { as: asOutsider, method: "post", id: () => x.shareId, url: (id) => `/api/care-plan-shares/${id}/void`, body: () => ({ reason: "x" }) },
    "add a support person": { as: asOutsider, method: "post", id: () => x.participantId, url: (id) => `/api/participants/${id}/support-people`, body: () => ({ name: "x" }) },
    "record that nobody supports them": { as: asOutsider, method: "put", id: () => x.participantId, url: (id) => `/api/participants/${id}/support-people/none`, body: () => ({ none: true }) },
    "change a support person": { as: asOutsider, method: "patch", id: () => x.supportPersonId, url: (id) => `/api/support-people/${id}`, body: () => ({ name: "x" }) },
    "take a support person off": { as: asOutsider, method: "post", id: () => x.supportPersonId, url: (id) => `/api/support-people/${id}/remove` },
    "change an ECM enrollment": { as: narrow(["billing.enroll"]), method: "patch", id: () => x.ecmEnrollmentId, url: (id) => `/api/ecm-enrollments/${id}`, body: () => ({ population: "homelessness" }) },
    "link a referral in": {
      as: narrow(["incoming_referrals.manage"]), method: "post", id: () => x.participantId, url: () => `/api/incoming-referrals/${randomUUID()}/link`,
      body: (id) => ({ participantId: id }),
    },
  };

  for (const [name, probe] of Object.entries(probes)) {
    it(`for "${name}"`, async () => {
      const as = await probe.as();
      const send = (id: string) =>
        probe.method === "get" ? as.get(probe.url(id)) : as[probe.method](probe.url(id), probe.body?.(id) ?? {});
      const theirs = await send(probe.id());
      const nothing = await send(randomUUID());
      expect(theirs.status).toBe(404);
      expect({ status: theirs.status, body: theirs.body }).toEqual({ status: nothing.status, body: nothing.body });
    });
  }

  it("left everything as it was", async () => {
    const record = (await owner.get(`/api/participants/${x.participantId}`)).body;
    expect(record.episodeStatus).toBe("open");
    expect(record.workerName).toBeTruthy();
    expect(record.notes).toHaveLength(1);
    expect(record.carePlanStatus).toBe("pending_review");
    expect(record.carePlanCoverage).toEqual({});
    expect(record.carePlanShares).toMatchObject([{ id: x.shareId, voidedAt: null }]);
    expect(record.supportPeople).toMatchObject({ people: [{ id: x.supportPersonId, name: "Rosa" }], noneRecordedAt: null });
    const [consent] = await db.select().from(consents).where(eq(consents.id, x.consentId));
    expect(consent.revokedAt).toBeNull();
    const h = (await owner.get(`/api/participants/${x.participantId}/housing`)).body;
    expect(h.current.voidedAt).toBeNull();
    expect(h.services.every((r: { voidedAt: string | null }) => r.voidedAt === null)).toBe(true);
    expect(h.tenancies[0]).toMatchObject({ moveOutDate: null, voidedAt: null });
    expect(h.deposits[0]).toMatchObject({ status: "requested", voidedAt: null });
    const untouched = { note: null, outcome: null, voidedAt: null };
    expect((await owner.get(`/api/participants/${x.participantId}/appointments`)).body).toMatchObject([untouched]);
    expect((await owner.get(`/api/participants/${x.participantId}/rides`)).body.rides).toMatchObject([untouched]);
    expect((await owner.get(`/api/participants/${x.participantId}/financial-assistance`)).body.entries).toMatchObject([{ note: null, voidedAt: null }]);
    expect(h.authorizations.every((a: { endedDate: string | null; voidedAt: string | null }) => !a.endedDate && !a.voidedAt)).toBe(true);
  });

  it("left the outreach on their referral as it was", async () => {
    const attempts = await db.select().from(referralOutreach).where(eq(referralOutreach.referralId, x.referralInId));
    expect(attempts).toMatchObject([{ id: x.outreachId, voidedAt: null }]);
    const [referral] = await db.select().from(incomingReferrals).where(eq(incomingReferrals.id, x.referralInId));
    expect(referral!.lateReason).toBeNull();
  });

  it("keeps the housing overview and the service export to the records the caller can see", async () => {
    const overview = (await outsider.get("/api/housing/overview")).body;
    expect(overview.depositsAwaitingDecision.map((d: { participantId: string }) => d.participantId)).not.toContain(x.participantId);
    expect(overview.active.map((a: { participantId: string }) => a.participantId)).not.toContain(x.participantId);
    const exporter = await narrow(["housing.export"])();
    const csv = await app.inject({ method: "POST", url: "/api/housing/service-export", payload: { from: isoDaysAgo(10), to: isoDaysAgo(0) }, headers: { cookie: exporter.cookie! } });
    expect(csv.statusCode).toBe(200);
    expect(csv.body.split("\r\n")).toHaveLength(1);
  });
});
