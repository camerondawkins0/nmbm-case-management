import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, carePlans, consents, incomingReferrals, noteRevisions } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import { orgTime, todayInOrg } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, admit, unique, isoDaysAgo } from "./support/fixtures.js";

// What a health plan's audit looks for that a record had no place for: what
// a contact was, what a care plan covers and who it went to, the people a
// client wants involved, and what an ECM enrollment says about the plan.

let app: FastifyInstance;
let db: Db;
let chw: Client;
let chwId: string;
let director: Client;
let directorId: string;
let billing: Client;
let intake: Client;
let intern: Client;
let internId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  billing = await signIn(app, (await staff(db, "billing_coordinator")).email);
  intake = await signIn(app, (await staff(db, "intake_specialist")).email);
  const i = await staff(db, "apcc_acsw_intern");
  internId = i.id;
  intern = await signIn(app, i.email);
});
afterAll(async () => app?.close());

const mine = (extra: { workerId?: string; startDate?: string } = {}) => admit(db, { workerId: chwId, actorId: directorId, ...extra });
type Ids = Awaited<ReturnType<typeof mine>>;
const record = async (id: string) => (await chw.get(`/api/participants/${id}`)).body;
const auditOf = async (entityId: string, action: string) =>
  (await db.select().from(auditLog).where(and(eq(auditLog.entityId, entityId), eq(auditLog.action, action))).orderBy(auditLog.createdAt)).map((a) => a.detail);
async function withPlan() {
  const c = await mine();
  const plan = await chw.post("/api/care-plans", { ...c, goals: "Stable housing." });
  expect(plan.status).toBe(201);
  return { ...c, planId: plan.body.id as string };
}
const approve = async (planId: string) => {
  expect((await chw.post(`/api/care-plans/${planId}/submit`)).status).toBe(200);
  expect((await director.post(`/api/care-plans/${planId}/approve`)).status).toBe(200);
};

describe("what a contact was", () => {
  const write = (c: Ids, contactDetails: unknown, extra: Record<string, unknown> = {}) =>
    chw.post("/api/notes", { ...c, contactResult: "contacted", body: "Visit.", contactDetails, ...extra });

  it("is kept on the note, and never asked for", async () => {
    const c = await mine();
    const conference = { time: "14:30", method: "in_person", activities: ["health_coaching", "case_conference"], attendees: "Dr. Lee" };
    const res = await write(c, conference);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect((await write(c, undefined)).status).toBe(201);
    const kept = (await record(c.participantId)).notes.map((n: { contactDetails: unknown }) => n.contactDetails);
    expect(kept).toContainEqual({ ...conference, activities: ["case_conference", "health_coaching"] });
    expect(kept).toContainEqual(null);
  });

  it("asks who was at a case conference, and when coaching was and how", async () => {
    const c = await mine();
    const conference = await write(c, { time: "14:30", activities: ["case_conference"] });
    expect(conference.status).toBe(422);
    expect(JSON.stringify(conference.body)).toContain("List who was at the case conference");
    expect((await write(c, { activities: ["case_conference"], attendees: "Dr. Lee" })).status).toBe(422);
    expect((await write(c, { method: "phone", activities: ["health_coaching"] })).status).toBe(422);
    expect((await write(c, { time: "14:30", activities: ["health_coaching"] })).status).toBe(422);
    expect((await write(c, { time: "14:30", method: "phone", activities: ["health_coaching"] })).status).toBe(201);
    // Nobody was reached, so nothing was covered.
    expect((await write(c, { activities: ["scheduling"] }, { contactResult: "no_contact" })).status).toBe(422);
    expect((await write(c, { time: "14:30", method: "phone", activities: [] }, { contactResult: "no_contact" })).status).toBe(201);
    expect((await write(c, { time: "25:00" })).status).toBe(400);
  });

  it("stays through an edit that leaves it out, and what it said before is kept", async () => {
    const c = await mine();
    const first = { time: "09:00", method: "phone", activities: ["scheduling"], attendees: null };
    const id = (await write(c, first)).body.note.id as string;
    const now = async () => (await record(c.participantId)).notes[0].contactDetails;
    expect((await chw.patch(`/api/notes/${id}`, { body: "Visit, at home." })).status).toBe(200);
    expect(await now()).toEqual(first);
    const second = { ...first, time: "10:15" };
    expect((await chw.patch(`/api/notes/${id}`, { contactDetails: second })).status).toBe(200);
    expect(await now()).toEqual(second);
    const kept = await db.select().from(noteRevisions).where(eq(noteRevisions.noteId, id));
    expect(kept.map((r) => r.contactDetails)).toEqual([first, first]);
    // It turns out nobody was reached: when and how stand, what it covered doesn't.
    expect((await chw.patch(`/api/notes/${id}`, { contactResult: "no_contact" })).status).toBe(200);
    expect(await now()).toEqual({ ...second, activities: [] });
    expect((await chw.patch(`/api/notes/${id}`, { contactDetails: null })).status).toBe(200);
    expect(await now()).toBeNull();
  });
});

describe("what a care plan covers and who it went to", () => {
  it("marks one area without touching another, and takes a mark off", async () => {
    const c = await withPlan();
    const mark = (body: unknown, as = chw) => as.patch(`/api/care-plans/${c.planId}/coverage`, body);
    expect((await mark({ physical_health: "yes", oral_health: "not_needed" })).status).toBe(200);
    expect((await mark({ mental_health: "yes" })).status).toBe(200);
    expect((await mark({ oral_health: null })).status).toBe(200);
    expect((await record(c.participantId)).carePlanCoverage).toEqual({ physical_health: "yes", mental_health: "yes" });
    expect((await mark({ feet: "yes" })).status).toBe(400);
    expect((await mark({ mental_health: "maybe" })).status).toBe(400);
    // Which area changed, never what was said about it.
    expect(await auditOf(c.planId, "care_plan.coverage_marked")).toEqual(["Changed: Physical health, Oral health", "Changed: Mental health", "Changed: Oral health"]);
    // Nothing new to say, nothing in the trail.
    await mark({ mental_health: "yes" });
    expect(await auditOf(c.planId, "care_plan.coverage_marked")).toHaveLength(3);
    expect((await mark({ mental_health: "yes" }, billing)).status).toBe(403);
  });

  it("keeps the approval through a mark and a share, unlike a change to the plan", async () => {
    const c = await withPlan();
    await approve(c.planId);
    expect((await chw.patch(`/api/care-plans/${c.planId}/coverage`, { physical_health: "yes" })).status).toBe(200);
    expect((await chw.post(`/api/care-plans/${c.planId}/shares`, { sharedOn: isoDaysAgo(0), recipients: ["health_plan"] })).status).toBe(201);
    expect((await record(c.participantId)).flags.carePlan.status).toBe("approved");
  });

  it("records who it was shared with, and voids one entered by mistake", async () => {
    const c = await withPlan();
    const share = (body: Record<string, unknown>) => chw.post(`/api/care-plans/${c.planId}/shares`, { sharedOn: isoDaysAgo(1), recipients: ["primary_care"], ...body });
    expect((await share({ sharedOn: isoDaysAgo(-1) })).status).toBe(422);
    expect((await share({ recipients: [] })).status).toBe(400);
    expect((await share({ recipients: ["other"] })).status).toBe(400);
    const made = await share({ recipients: ["other", "care_team"], detail: "Probation officer" });
    expect(made.status).toBe(201);
    expect((await record(c.participantId)).carePlanShares).toMatchObject([{ sharedOn: isoDaysAgo(1), recipients: ["other", "care_team"], detail: "Probation officer", voidedAt: null }]);
    // Who else it went to can name a person, so the trail leaves it out.
    expect((await auditOf(c.planId, "care_plan.shared")).join()).not.toContain("Probation");
    expect((await chw.post(`/api/care-plan-shares/${made.body.id}/void`, { reason: "Wrong client" })).status).toBe(200);
    expect((await record(c.participantId)).carePlanShares).toMatchObject([{ voidReason: "Wrong client" }]);
    expect((await chw.post(`/api/care-plan-shares/${made.body.id}/void`, { reason: "again" })).status).toBe(409);
  });

  it("remembers when it was first approved, whatever happens after", async () => {
    const c = await withPlan();
    await approve(c.planId);
    const stored = async () => (await db.select().from(carePlans).where(eq(carePlans.id, c.planId)))[0]!;
    const first = (await stored()).firstApprovedAt!;
    expect(first).toBeInstanceOf(Date);
    expect((await chw.post(`/api/care-plans/${c.planId}/goals`, { title: "A new goal" })).status).toBe(201);
    expect(await stored()).toMatchObject({ approvedAt: null, firstApprovedAt: first, firstApprovedById: directorId });
    await approve(c.planId);
    expect((await stored()).firstApprovedAt).toEqual(first);
    expect((await stored()).approvedAt!.getTime()).toBeGreaterThan(first.getTime());
  });

  it("keeps an approval given before there was a first one to keep", async () => {
    const c = await withPlan();
    await approve(c.planId);
    const old = new Date(Date.now() - 40 * 86_400_000);
    await db.update(carePlans).set({ approvedAt: old, firstApprovedAt: null, firstApprovedById: null }).where(eq(carePlans.id, c.planId));
    await chw.post(`/api/care-plans/${c.planId}/goals`, { title: "A new goal" });
    expect((await db.select().from(carePlans).where(eq(carePlans.id, c.planId)))[0]).toMatchObject({ firstApprovedAt: old, firstApprovedById: directorId });
  });
});

describe("the people a client wants involved", () => {
  const release = async (participantId: string, type = "release_of_information") =>
    (await chw.post("/api/consents", { participantId, type, formName: "Release for family", signedDate: isoDaysAgo(5) })).body.id as string;

  it("lists them with their release, and says when it stops standing", async () => {
    const c = await mine();
    const consentId = await release(c.participantId);
    const made = await chw.post(`/api/participants/${c.participantId}/support-people`, { name: "Rosa", relationship: "Sister", phone: "(562) 555-0134", consentId });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const people = async () => (await record(c.participantId)).supportPeople.people;
    expect(await people()).toMatchObject([{ name: "Rosa", phone: "5625550134", consentName: "Release for family", releaseCurrent: true }]);
    await db.update(consents).set({ expiresDate: isoDaysAgo(1) }).where(eq(consents.id, consentId));
    expect(await people()).toMatchObject([{ releaseCurrent: false }]);
    // Their number can still be put right without a new release.
    const fixed = { name: "Rosa", relationship: "Sister", phone: "5625550135", consentId };
    expect((await chw.patch(`/api/support-people/${made.body.id}`, fixed)).status).toBe(200);
    expect(await people()).toMatchObject([{ phone: "5625550135" }]);
    expect((await auditOf(c.participantId, "participant.support_people_changed")).join()).not.toContain("Rosa");
  });

  it("takes only this client's own release, still standing", async () => {
    const c = await mine();
    const add = (consentId: string) => chw.post(`/api/participants/${c.participantId}/support-people`, { name: "Rosa", consentId });
    expect((await add(await release((await mine()).participantId))).status).toBe(422);
    expect((await add(await release(c.participantId, "general_services"))).status).toBe(422);
    const revoked = await release(c.participantId);
    await chw.post(`/api/consents/${revoked}/revoke`, { reason: "Asked to" });
    expect((await add(revoked)).status).toBe(422);
    expect((await record(c.participantId)).supportPeople.people).toEqual([]);
  });

  it("is somebody or nobody, never both", async () => {
    const c = await mine();
    const none = (value: boolean) => chw.put(`/api/participants/${c.participantId}/support-people/none`, { none: value });
    const now = async () => (await record(c.participantId)).supportPeople;
    expect((await none(true)).status).toBe(200);
    expect((await now()).noneRecordedAt).not.toBeNull();
    const made = await chw.post(`/api/participants/${c.participantId}/support-people`, { name: "Rosa" });
    expect((await now()).noneRecordedAt).toBeNull();
    expect((await none(true)).status).toBe(409);
    expect((await chw.post(`/api/support-people/${made.body.id}/remove`)).status).toBe(200);
    expect((await now()).people).toEqual([]);
    expect((await chw.post(`/api/support-people/${made.body.id}/remove`)).status).toBe(409);
    expect((await chw.patch(`/api/support-people/${made.body.id}`, { name: "Rosa" })).status).toBe(409);
    expect((await none(true)).status).toBe(200);
  });

  it("is for whoever may change a client's details", async () => {
    const c = await mine({ workerId: internId });
    expect((await intern.post(`/api/participants/${c.participantId}/support-people`, { name: "Rosa" })).status).toBe(201);
    expect((await billing.post(`/api/participants/${c.participantId}/support-people`, { name: "Rosa" })).status).toBe(403);
  });
});

describe("an ECM enrollment", () => {
  let contractId: string;
  beforeAll(async () => {
    contractId = (await billing.post("/api/billing/contracts", { name: unique("Kaiser ECM "), payer: "kaiser", invoicePayerName: "Kaiser" })).body.id;
  });
  const enroll = async (extra: Record<string, unknown> = {}) => {
    const c = await mine({ startDate: isoDaysAgo(90) });
    const res = await director.post(`/api/participants/${c.participantId}/ecm-enrollments`, { contractId, enrollmentDate: isoDaysAgo(60), ...extra });
    return { ...c, res, id: res.body.id as string };
  };

  it("takes its population from the state's list, and when the plan was told", async () => {
    const c = await enroll({ population: "homelessness", planNotifiedOn: isoDaysAgo(50) });
    expect(c.res.body).toMatchObject({ population: "homelessness", planNotifiedOn: isoDaysAgo(50) });
    expect((await enroll({ population: "unhoused" })).res.status).toBe(400);
    expect((await enroll({ planNotifiedOn: isoDaysAgo(-1) })).res.status).toBe(422);
  });

  it("can have them filled in later, and nothing else about it changed", async () => {
    const c = await enroll();
    const change = (body: Record<string, unknown>, as = director) => as.patch(`/api/ecm-enrollments/${c.id}`, body);
    const res = await change({ population: "birth_equity", planNotifiedOn: isoDaysAgo(3), enrollmentDate: isoDaysAgo(1) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ population: "birth_equity", planNotifiedOn: isoDaysAgo(3), enrollmentDate: isoDaysAgo(60) });
    expect((await change({ planNotifiedOn: isoDaysAgo(-1) })).status).toBe(422);
    expect((await change({ endNotifiedOn: isoDaysAgo(0) })).status).toBe(409);
    expect((await change({ population: null }, chw)).status).toBe(403);
    // That it changed, not which population: that's a fact about their health.
    expect((await auditOf(c.participantId, "billing.enrollment_changed")).join()).toBe(`Changed: population of focus; plan told none to ${isoDaysAgo(3)}`);
  });

  it("says when the plan was told it ended", async () => {
    const c = await enroll();
    const end = { disenrollmentDate: isoDaysAgo(2), disenrollmentReason: "Moved away" };
    expect((await director.post(`/api/ecm-enrollments/${c.id}/disenroll`, { ...end, endNotifiedOn: isoDaysAgo(-1) })).status).toBe(422);
    expect((await director.post(`/api/ecm-enrollments/${c.id}/disenroll`, end)).status).toBe(200);
    const res = await director.patch(`/api/ecm-enrollments/${c.id}`, { endNotifiedOn: isoDaysAgo(1) });
    expect(res.body).toMatchObject({ endNotifiedOn: isoDaysAgo(1), disenrollmentReason: "Moved away" });
  });
});

describe("a referral from a health plan", () => {
  const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000);
  async function referred(hours: number) {
    const at = hoursAgo(hours);
    const res = await intake.post("/api/incoming-referrals", {
      receivedDate: todayInOrg(at), receivedTime: orgTime(at), sourceType: "health_plan", firstName: unique("R"), lastName: unique("I"), reason: "ECM", planFeed: "daily",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const c = await mine();
    const id = res.body.id as string;
    await db.update(incomingReferrals).set({ status: "admitted", participantId: c.participantId, episodeId: c.episodeId, admittedAt: new Date(), admittedById: directorId }).where(eq(incomingReferrals.id, id));
    return { ...c, id };
  }

  it("says how the plan sent it, and that can be put right", async () => {
    const r = await referred(5);
    expect((await intake.get(`/api/incoming-referrals/${r.id}`)).body.planFeed).toBe("daily");
    expect((await intake.patch(`/api/incoming-referrals/${r.id}`, { planFeed: "monthly" })).status).toBe(200);
    expect((await intake.get(`/api/incoming-referrals/${r.id}`)).body.planFeed).toBe("monthly");
    expect(await auditOf(r.id, "incoming_referral.changed")).toEqual(["sent by the plan as daily to monthly"]);
  });

  it("is answered at the time a note gives, not when it was typed", async () => {
    const r = await referred(100);
    const answer = async () => (await record(r.participantId)).referralsIn[0].outreach;
    const called = hoursAgo(50);
    const note = (at: Date) =>
      chw.post("/api/notes", { ...r, contactResult: "contacted", body: "Called.", serviceDate: todayInOrg(at), contactDetails: { time: orgTime(at), method: "phone" } });
    // One minute before the plan's referral came in isn't an answer to it.
    expect((await note(new Date(hoursAgo(100).getTime() - 60_000))).status).toBe(201);
    expect((await answer()).state).toBe("missed");
    await note(called);
    const got = await answer();
    expect(got.state).toBe("on_time");
    expect(orgTime(new Date(got.firstAt))).toBe(orgTime(called));
    expect(todayInOrg(new Date(got.firstAt))).toBe(todayInOrg(called));
  });
});

describe("the whole record, exported", () => {
  it("has all of it", async () => {
    const c = await withPlan();
    await chw.patch(`/api/care-plans/${c.planId}/coverage`, { physical_health: "yes" });
    await chw.post(`/api/care-plans/${c.planId}/shares`, { sharedOn: isoDaysAgo(1), recipients: ["care_team"] });
    await chw.post(`/api/participants/${c.participantId}/support-people`, { name: "Rosa" });
    await chw.post("/api/notes", { ...c, contactResult: "contacted", body: "Visit.", contactDetails: { time: "09:00", method: "phone" } });
    const res = await director.post(`/api/participants/${c.participantId}/record-export`, { purpose: "participant_request" });
    expect(res.status).toBe(200);
    expect(res.body.supportPeople.people).toMatchObject([{ name: "Rosa" }]);
    expect(res.body.carePlans).toMatchObject([{ coverage: { physical_health: "yes" }, shares: [{ recipients: ["care_team"] }] }]);
    expect(JSON.stringify(res.body.notes)).toContain('"time":"09:00"');
  });
});
