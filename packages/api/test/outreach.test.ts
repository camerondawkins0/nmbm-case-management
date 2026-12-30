import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, incomingReferrals, notes, referralOutreach } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import {
  addBusinessDays,
  businessDaysBetween,
  noteContactAt,
  orgInstant,
  orgTime,
  outreachDueAt,
  outreachLastWorkingDay,
  outreachState,
  spanInWords,
  todayInOrg,
  type OutreachCompliance,
} from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique } from "./support/fixtures.js";

// Monday, January 4, 2027, and the days after it, by Long Beach's clock.
const at = (day: string, time: string) => orgInstant(day, time);

describe("the 72 hours", () => {
  it("run from the moment the referral came in, nights and weekends included", () => {
    expect(outreachDueAt(at("2027-01-04", "10:00"), "routine")).toEqual(at("2027-01-07", "10:00"));
    // Thursday afternoon falls on a Sunday.
    expect(outreachDueAt(at("2027-01-07", "16:00"), null)).toEqual(at("2027-01-10", "16:00"));
  });

  it("give an urgent referral the end of the second business day when that's sooner", () => {
    const due = outreachDueAt(at("2027-01-04", "10:00"), "urgent");
    expect(todayInOrg(due)).toBe("2027-01-06");
    expect(orgTime(due)).toBe("23:59");
    // Over a weekend the second business day is later, so the hours decide.
    expect(outreachDueAt(at("2027-01-07", "16:00"), "urgent")).toEqual(at("2027-01-10", "16:00"));
  });

  it("are 72 real hours across a change of the clocks", () => {
    // Daylight saving starts March 14, 2027, at 2 AM.
    expect(outreachDueAt(at("2027-03-12", "10:00"), "routine")).toEqual(at("2027-03-15", "11:00"));
    expect(at("2027-07-01", "09:30").toISOString()).toBe("2027-07-01T16:30:00.000Z");
    expect(at("2027-01-01", "09:30").toISOString()).toBe("2027-01-01T17:30:00.000Z");
  });

  it("count business days Monday to Friday", () => {
    expect(addBusinessDays("2027-01-08", 1)).toBe("2027-01-11");
    expect(businessDaysBetween("2027-01-08", "2027-01-11")).toBe(1);
    expect(businessDaysBetween("2027-01-04", "2027-01-11")).toBe(5);
  });

  it("are met by an attempt at the deadline, not one minute after", () => {
    const dueAt = at("2027-01-07", "10:00");
    const now = at("2027-01-20", "10:00");
    expect(outreachState({ dueAt, firstAt: at("2027-01-07", "10:00") }, now)).toBe("on_time");
    expect(outreachState({ dueAt, firstAt: at("2027-01-07", "10:01") }, now)).toBe("late");
    expect(outreachState({ dueAt, firstAt: null }, now)).toBe("missed");
    expect(outreachState({ dueAt, firstAt: null }, at("2027-01-07", "09:59"))).toBe("due");
    // Closed with no attempt: owed one only if the deadline had gone.
    expect(outreachState({ dueAt, firstAt: null, closedAt: at("2027-01-06", "10:00") }, now)).toBe("ended_first");
    expect(outreachState({ dueAt, firstAt: null, closedAt: at("2027-01-08", "10:00") }, now)).toBe("missed");
  });

  it("make a weekend deadline Friday's work", () => {
    const sunday = at("2027-01-10", "16:00");
    expect(outreachLastWorkingDay(sunday, at("2027-01-07", "17:00"))).toBe(false);
    expect(outreachLastWorkingDay(sunday, at("2027-01-08", "09:00"))).toBe(true);
    expect(outreachLastWorkingDay(at("2027-01-07", "10:00"), at("2027-01-06", "09:00"))).toBe(false);
  });

  it("take a note written up later as the end of its day", () => {
    const sameDay = at("2027-01-06", "15:00");
    expect(noteContactAt("2027-01-06", sameDay)).toEqual(sameDay);
    const later = noteContactAt("2027-01-06", at("2027-01-08", "09:00"));
    expect(todayInOrg(later)).toBe("2027-01-06");
    expect(orgTime(later)).toBe("23:59");
  });

  it("are said in words", () => {
    expect(spanInWords(20 * 60_000)).toBe("20 minutes");
    expect(spanInWords(-3_600_000)).toBe("1 hour");
    expect(spanInWords(52 * 3_600_000)).toBe("2 days 4 hours");
    expect(spanInWords(48 * 3_600_000)).toBe("2 days");
  });
});

let app: FastifyInstance;
let db: Db;
let intake: Client;
let intakeId: string;
let chw: Client;
let chwId: string;
let otherChw: Client;
let director: Client;
let qa: Client;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const i = await staff(db, "intake_specialist");
  intakeId = i.id;
  intake = await signIn(app, i.email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
  director = await signIn(app, (await staff(db, "clinical_director")).email);
  qa = await signIn(app, (await staff(db, "quality_assurance_coordinator")).email);
});
afterAll(async () => app?.close());

const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000);
const day = (d: Date) => todayInOrg(d);

const planReferral = (received: Date, extra: Record<string, unknown> = {}) => ({
  receivedDate: day(received),
  receivedTime: orgTime(received),
  sourceType: "health_plan",
  sourceName: "Molina care team",
  firstName: unique("Out"),
  lastName: unique("Reach"),
  reason: "ECM",
  ...extra,
});
async function received(hours: number, extra: Record<string, unknown> = {}) {
  const res = await intake.post("/api/incoming-referrals", planReferral(hoursAgo(hours), extra));
  expect(res.status).toBe(201);
  return res.body as { id: string; lastName: string };
}
const attempt = (when: Date, extra: Record<string, unknown> = {}) => ({
  attemptedDate: day(when),
  attemptedTime: orgTime(when),
  method: "phone",
  reached: false,
  ...extra,
});
const answer = async (id: string) => (await intake.get(`/api/incoming-referrals/${id}`)).body.outreach;

describe("recording a health plan's referral", () => {
  it("asks for the time it came in, which nobody else's needs", async () => {
    const res = await intake.post("/api/incoming-referrals", planReferral(hoursAgo(1), { receivedTime: null }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain("Enter the time the referral came in");
    const hospital = await intake.post("/api/incoming-referrals", planReferral(hoursAgo(1), { receivedTime: null, sourceType: "hospital" }));
    expect(hospital.status).toBe(201);
    // No clock on it either.
    expect(await answer(hospital.body.id)).toBeNull();
  });

  it("refuses a time that hasn't come, and a plan that assigned before it referred", async () => {
    expect((await intake.post("/api/incoming-referrals", planReferral(new Date(Date.now() + 10 * 60_000)))).status).toBe(422);
    const back = planReferral(hoursAgo(1), { planReferralDate: "2027-01-05", planAssignedDate: "2027-01-04" });
    expect((await intake.post("/api/incoming-referrals", back)).status).toBe(400);
  });

  it("leaves a referral from before the time was kept unchecked", async () => {
    const r = await received(100);
    await db.update(incomingReferrals).set({ receivedAt: null }).where(eq(incomingReferrals.id, r.id));
    expect(await answer(r.id)).toBeNull();
    const move = await intake.patch(`/api/incoming-referrals/${r.id}`, { receivedDate: day(hoursAgo(5)), receivedTime: "00:00" });
    expect(move.status).toBe(409);
  });

  it("puts the soonest deadline with nobody on it at the top of the queue", async () => {
    const later = await received(2);
    const sooner = await received(60);
    const handled = await received(65);
    await intake.post(`/api/incoming-referrals/${handled.id}/outreach`, attempt(hoursAgo(1)));
    const ids = ((await intake.get("/api/incoming-referrals")).body as { id: string }[]).map((r) => r.id);
    expect(ids.indexOf(sooner.id)).toBeLessThan(ids.indexOf(later.id));
    expect(ids.indexOf(later.id)).toBeLessThan(ids.indexOf(handled.id));
  });
});

describe("was this client reached out to within 72 hours", () => {
  it("is answered by an attempt, reached or not, and says which", async () => {
    const r = await received(50);
    expect(await answer(r.id)).toMatchObject({ state: "due", firstAt: null });
    const made = hoursAgo(20);
    expect((await intake.post(`/api/incoming-referrals/${r.id}/outreach`, attempt(made))).status).toBe(201);
    expect(await answer(r.id)).toMatchObject({ state: "on_time", firstMethod: "phone", reachedAt: null });
    await intake.post(`/api/incoming-referrals/${r.id}/outreach`, attempt(hoursAgo(2), { method: "in_person", reached: true }));
    const now = await answer(r.id);
    expect(now.firstMethod).toBe("phone");
    expect(now.reachedAt).not.toBeNull();
    // Somebody is on it.
    expect((await intake.get(`/api/incoming-referrals/${r.id}`)).body.status).toBe("contacting");
  });

  it("goes by when the attempt was made, not when it was typed", async () => {
    const r = await received(100);
    expect((await answer(r.id)).state).toBe("missed");
    await intake.post(`/api/incoming-referrals/${r.id}/outreach`, attempt(hoursAgo(40)));
    expect((await answer(r.id)).state).toBe("on_time");
  });

  it("asks why when the first attempt was late, once", async () => {
    const r = await received(100);
    const url = `/api/incoming-referrals/${r.id}/outreach`;
    const refused = await intake.post(url, attempt(hoursAgo(3)));
    expect(refused.status).toBe(422);
    expect(refused.body.message ?? JSON.stringify(refused.body)).toContain("Say why it was late");
    expect((await intake.post(url, attempt(hoursAgo(3), { lateReason: "The plan sent a wrong number" }))).status).toBe(201);
    expect(await answer(r.id)).toMatchObject({ state: "late", lateReason: "The plan sent a wrong number" });
    // A second attempt is no longer the first, so it isn't asked again.
    expect((await intake.post(url, attempt(hoursAgo(1)))).status).toBe(201);
  });

  it("refuses an attempt before the referral came in or still to come", async () => {
    const r = await received(10);
    const url = `/api/incoming-referrals/${r.id}/outreach`;
    expect((await intake.post(url, attempt(hoursAgo(11)))).status).toBe(422);
    expect((await intake.post(url, attempt(new Date(Date.now() + 10 * 60_000)))).status).toBe(422);
    expect((await intake.post(url, attempt(hoursAgo(10)))).status).toBe(201);
  });

  it("forgets a voided attempt but keeps it", async () => {
    const r = await received(10);
    const made = await intake.post(`/api/incoming-referrals/${r.id}/outreach`, attempt(hoursAgo(1)));
    expect((await intake.post(`/api/referral-outreach/${made.body.id}/void`, { reason: "Wrong person" })).status).toBe(200);
    expect((await answer(r.id)).state).toBe("due");
    const detail = (await intake.get(`/api/incoming-referrals/${r.id}`)).body;
    expect(detail.attempts).toMatchObject([{ id: made.body.id, voidReason: "Wrong person" }]);
    expect((await intake.post(`/api/referral-outreach/${made.body.id}/void`, { reason: "again" })).status).toBe(409);
  });

  it("moves with a corrected time or priority, and keeps what they were", async () => {
    const r = await received(100);
    const to = hoursAgo(20);
    const res = await intake.patch(`/api/incoming-referrals/${r.id}`, { receivedDate: day(to), receivedTime: orgTime(to), priority: "urgent" });
    expect(res.status).toBe(200);
    expect(res.body.outreach.state).toBe("due");
    expect(res.body.receivedDate).toBe(day(to));
    const [line] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, r.id), eq(auditLog.action, "incoming_referral.changed")));
    expect(line!.detail).toContain(`to ${day(to)} ${orgTime(to)}`);
    expect(line!.detail).toContain("priority routine to urgent");
    // Not to after an attempt already logged: one of the two is wrong.
    await intake.post(`/api/incoming-referrals/${r.id}/outreach`, attempt(hoursAgo(10)));
    const past = hoursAgo(5);
    expect((await intake.patch(`/api/incoming-referrals/${r.id}`, { receivedDate: day(past), receivedTime: orgTime(past) })).status).toBe(422);
  });

  it("won't take a reason for outreach that wasn't late", async () => {
    const r = await received(10);
    expect((await intake.patch(`/api/incoming-referrals/${r.id}`, { lateReason: "x" })).status).toBe(409);
  });

  it("needs an attempt logged before closing as couldn't reach them", async () => {
    const r = await received(10);
    const close = () => intake.post(`/api/incoming-referrals/${r.id}/close`, { reason: "unable_to_reach" });
    expect((await close()).status).toBe(422);
    await intake.post(`/api/incoming-referrals/${r.id}/outreach`, attempt(hoursAgo(1)));
    expect((await close()).status).toBe(200);
  });
});

describe("after they're admitted", () => {
  // Admitted through the app's own link: an open stay, then the referral.
  async function admitted(hours: number, extra: Record<string, unknown> = {}) {
    const r = await received(hours, extra);
    const c = await admit(db, { workerId: chwId, actorId: intakeId });
    await db.update(incomingReferrals).set({ status: "admitted", participantId: c.participantId, episodeId: c.episodeId, admittedAt: new Date(), admittedById: intakeId }).where(eq(incomingReferrals.id, r.id));
    return { ...c, referralId: r.id };
  }
  const onRecord = async (participantId: string, referralId: string) =>
    (await chw.get(`/api/participants/${participantId}`)).body.referralsIn.find((r: { id: string }) => r.id === referralId);

  it("asks the case manager, on Today and the record, until somebody has tried", async () => {
    const c = await admitted(20);
    const card = async (as: Client) => ((await as.get("/api/dashboard")).body.firstOutreach as { referralId: string }[]).map((r) => r.referralId);
    expect(await card(chw)).toContain(c.referralId);
    expect(await card(otherChw)).not.toContain(c.referralId);
    expect((await onRecord(c.participantId, c.referralId)).outreach.state).toBe("due");

    const url = `/api/participants/${c.participantId}/referrals-in/${c.referralId}/outreach`;
    expect((await otherChw.post(url, attempt(hoursAgo(1)))).status).toBe(404);
    expect((await chw.post(url, attempt(hoursAgo(1), { reached: true }))).status).toBe(201);
    expect(await card(chw)).not.toContain(c.referralId);
    expect((await onRecord(c.participantId, c.referralId)).outreach.state).toBe("on_time");
  });

  it("shows whoever works the queue the open referrals, not every worker's clients", async () => {
    const waiting = await received(5);
    const c = await admitted(20);
    const ids = ((await intake.get("/api/dashboard")).body.firstOutreach as { referralId: string }[]).map((r) => r.referralId);
    expect(ids).toContain(waiting.id);
    expect(ids).not.toContain(c.referralId);
    // Nor the worker, somebody who isn't a client yet.
    const chws = ((await chw.get("/api/dashboard")).body.firstOutreach as { referralId: string }[]).map((r) => r.referralId);
    expect(chws).not.toContain(waiting.id);
  });

  it("won't log one referral's attempt through another client's record", async () => {
    const mine = await admitted(20);
    const waiting = await received(5);
    expect((await chw.post(`/api/participants/${mine.participantId}/referrals-in/${waiting.id}/outreach`, attempt(hoursAgo(1)))).status).toBe(404);
    expect((await chw.post(`/api/participants/${mine.participantId}/referrals-in/${waiting.id}/late-reason`, { lateReason: "x" })).status).toBe(404);
    expect((await chw.post(`/api/incoming-referrals/${mine.referralId}/outreach`, attempt(hoursAgo(1)))).status).toBe(403);
  });

  it("counts a contact note as the first contact", async () => {
    const c = await admitted(20);
    const note = await chw.post("/api/notes", { participantId: c.participantId, episodeId: c.episodeId, templateId: c.templateId, contactResult: "contacted", body: "Called." });
    const { outreach } = await onRecord(c.participantId, c.referralId);
    expect(outreach).toMatchObject({ state: "on_time", firstNoteId: note.body.note.id, firstMethod: null });
    expect(outreach.reachedAt).toBe(outreach.firstAt);
  });

  it("doesn't count a note from before the referral came in", async () => {
    const c = await admitted(20);
    await db.insert(notes).values({
      participantId: c.participantId, episodeId: c.episodeId, authorId: chwId, contactResult: "contacted",
      body: "Earlier.", serviceDate: day(hoursAgo(20)), createdAt: hoursAgo(21),
    });
    expect((await onRecord(c.participantId, c.referralId)).outreach.state).toBe("due");
  });

  it("lets a case manager void their own attempt and nobody else's", async () => {
    const c = await admitted(20);
    const url = `/api/participants/${c.participantId}/referrals-in/${c.referralId}/outreach`;
    const own = (await chw.post(url, attempt(hoursAgo(2)))).body.id;
    const theirs = (await intake.post(`/api/incoming-referrals/${c.referralId}/outreach`, attempt(hoursAgo(3)))).body.id;
    expect((await chw.post(`/api/referral-outreach/${theirs}/void`, { reason: "x" })).status).toBe(404);
    expect((await otherChw.post(`/api/referral-outreach/${own}/void`, { reason: "x" })).status).toBe(404);
    expect((await chw.post(`/api/referral-outreach/${own}/void`, { reason: "x" })).status).toBe(200);
    const [kept] = await db.select().from(referralOutreach).where(eq(referralOutreach.id, theirs));
    expect(kept!.voidedAt).toBeNull();
  });

  it("is a compliance finding while missed or unexplained, and not once a reason is given", async () => {
    const c = await admitted(100);
    const finding = async () => {
      const row = ((await director.get("/api/compliance")).body.clients as { participantId: string; findings: { issue: string; detail: string }[] }[]).find((x) => x.participantId === c.participantId);
      return row?.findings.find((f) => f.issue === "outreach_missed")?.detail;
    };
    expect(await finding()).toMatch(/^None logged, due /);
    // A late note answers it with nowhere to say why, so it's still asked.
    await chw.post("/api/notes", { participantId: c.participantId, episodeId: c.episodeId, templateId: c.templateId, contactResult: "contacted", body: "Called." });
    expect(await finding()).toMatch(/^Late with no reason given, due /);
    const why = await chw.post(`/api/participants/${c.participantId}/referrals-in/${c.referralId}/late-reason`, { lateReason: "Wrong number" });
    expect(why.status).toBe(200);
    expect(await finding()).toBeUndefined();
  });
});

describe("the monthly count", () => {
  const load = async (as: Client) => (await as.get("/api/compliance/outreach")).body as OutreachCompliance;
  const sum = (c: OutreachCompliance) =>
    c.months.reduce(
      (t, m) => ({ referrals: t.referrals + m.referrals, onTime: t.onTime + m.onTime, late: t.late + m.late, missed: t.missed + m.missed, endedFirst: t.endedFirst + m.endedFirst }),
      { referrals: 0, onTime: 0, late: 0, missed: 0, endedFirst: 0 },
    );

  it("adds each referral once, where its answer puts it, and leaves mistakes out", async () => {
    const before = sum(await load(director));
    const inTime = await received(30);
    await intake.post(`/api/incoming-referrals/${inTime.id}/outreach`, attempt(hoursAgo(1)));
    const late = await received(100);
    await intake.post(`/api/incoming-referrals/${late.id}/outreach`, attempt(hoursAgo(1), { lateReason: "Holiday" }));
    const missed = await received(100);
    const withdrawn = await received(30);
    await intake.post(`/api/incoming-referrals/${withdrawn.id}/close`, { reason: "referred_elsewhere" });
    const mistake = await received(100);
    await intake.post(`/api/incoming-referrals/${mistake.id}/close`, { reason: "entered_in_error" });
    const after = await load(director);
    expect(sum(after)).toEqual({
      referrals: before.referrals + 4,
      onTime: before.onTime + 1,
      late: before.late + 1,
      missed: before.missed + 1,
      endedFirst: before.endedFirst + 1,
    });
    const listed = after.problems.map((p) => p.referralId);
    expect(listed).toEqual(expect.arrayContaining([late.id, missed.id]));
    for (const id of [inTime.id, withdrawn.id, mistake.id]) expect(listed).not.toContain(id);
    for (const m of after.months) {
      const answered = m.onTime + m.late + m.missed;
      expect(m.percentOnTime).toBe(answered === 0 ? null : Math.floor((m.onTime / answered) * 100));
    }
  });

  it("names somebody who isn't a client only to people who work referrals", async () => {
    const r = await received(100);
    const find = (c: OutreachCompliance) => c.problems.find((p) => p.referralId === r.id);
    expect(find(await load(director))!.lastName).toBe(r.lastName);
    // QA sees every client, and this person isn't one: counted, not named.
    expect(find(await load(qa))).toMatchObject({ firstName: null, lastName: null });
  });

  it("is only the reader's own clients without sight of everyone", async () => {
    const r = await received(100);
    const narrow = await signIn(app, (await staffWith(db, ["compliance.view", "participants.read.own"])).email);
    const theirs = await load(narrow);
    expect(theirs.problems.map((p) => p.referralId)).not.toContain(r.id);
    expect(theirs.months).toEqual([]);
    expect((await chw.get("/api/compliance/outreach")).status).toBe(403);
  });
});
