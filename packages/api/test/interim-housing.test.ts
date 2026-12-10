import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, housingStays } from "@nmbm/db";
import { and, eq, desc } from "drizzle-orm";
import { monthlyUtilization, nightsWithin, quarterlyUtilization } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, isoDaysAgo, unique } from "./support/fixtures.js";

let app: FastifyInstance;
let db: Db;
let director: Client;
let directorId: string;
let chw: Client;
let chwId: string;
let otherChw: Client;
let otherChwId: string;
let admin: Client;
let billing: Client;
let intake: Client;

// Settings lists every test can choose from.
let agreement: string;
let positive: string;
let jail: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  const c = await staff(db, "community_health_worker");
  chwId = c.id;
  chw = await signIn(app, c.email);
  const o = await staff(db, "community_health_worker");
  otherChwId = o.id;
  otherChw = await signIn(app, o.email);
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  billing = await signIn(app, (await staff(db, "billing_coordinator")).email);
  intake = await signIn(app, (await staff(db, "intake_specialist")).email);

  const item = async (list: string, body: Record<string, unknown>) => {
    const res = await admin.post(`/api/admin/config/lists/${list}/items`, body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  agreement = await item("housing_agreements", { label: unique("Interim ") });
  positive = await item("housing_exit_outcomes", { label: unique("Permanent housing "), exitCounts: ["positive_housing"] });
  jail = await item("housing_exit_outcomes", { label: unique("Jail "), exitCounts: ["institution"] });
});
afterAll(async () => app?.close());

type Ids = { participantId: string; episodeId: string };
const client = (workerId = chwId) => admit(db, { workerId, actorId: directorId, startDate: isoDaysAgo(400) });

// A house of its own for each test, so none depends on another's beds.
async function house(rooms: { name: string; beds: string[]; rent?: string; bedType?: string }[] = [{ name: "1", beds: ["A", "B"], rent: "450.00" }]) {
  const site = await director.post("/api/housing/sites", { name: unique("House ") });
  expect(site.status, JSON.stringify(site.body)).toBe(201);
  for (const r of rooms) {
    const res = await director.post("/api/housing/rooms", { siteId: site.body.id, name: r.name, bedLabels: r.beds, monthlyRent: r.rent ?? null, ...(r.bedType ? { bedType: r.bedType } : {}) });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  }
  const setup = await director.get(`/api/housing/sites/${site.body.id}/setup`);
  const beds = Object.fromEntries(
    setup.body.rooms.flatMap((r: any) => r.beds.map((b: any) => [`${r.name}${b.label}`, b.id as string])),
  ) as Record<string, string>;
  return { siteId: site.body.id as string, beds };
}

const place = (p: Ids, bedId: string, extra: Record<string, unknown> = {}, as: Client = chw) =>
  as.post("/api/housing/placements", { bedId, participantId: p.participantId, entryDate: isoDaysAgo(30), ...extra });

const exit = (stayId: string, extra: Record<string, unknown> = {}, as: Client = chw) =>
  as.post(`/api/housing/placements/${stayId}/exit`, { exitDate: isoDaysAgo(1), exitOutcomeId: positive, ...extra });

const boardOf = async (siteId: string, as: Client = chw) => (await as.get(`/api/housing/sites/${siteId}/board`)).body;

describe("bed nights, on the tracker's convention", () => {
  it("counts the entry day and not the exit day", () => {
    // 9 March to 9 April is 31 nights, not 32.
    expect(nightsWithin("2026-03-09", "2026-04-09", "2026-01-01", "2027-01-01", "2026-12-01")).toBe(31);
    // Split across the months it touches: 23 in March, 8 in April.
    expect(nightsWithin("2026-03-09", "2026-04-09", "2026-03-01", "2026-04-01", "2026-12-01")).toBe(23);
    expect(nightsWithin("2026-03-09", "2026-04-09", "2026-04-01", "2026-05-01", "2026-12-01")).toBe(8);
    // A stay still running counts through today.
    expect(nightsWithin("2026-11-20", null, "2026-11-01", "2026-12-01", "2026-11-25")).toBe(5);
  });

  it("works out beds in service, occupancy and exits by month, and nothing for an unasked question", () => {
    const months = monthlyUtilization({
      beds: [{ id: "a", active: true }, { id: "b", active: true }, { id: "gone", active: false }],
      // Bed b is out for the first ten nights of April.
      outages: [{ bedId: "b", startsOn: "2026-04-01", endsOn: "2026-04-11" }],
      stays: [
        { entryDate: "2026-03-09", exitDate: "2026-04-09", enrolledInEducation: null, counts: ["positive_housing"], followUps: [{ dayOffset: 90, stillHoused: true }] },
      ],
      notes: [{ month: "2026-05-01", narrative: "Set by hand", totalBedsOverride: 5 }],
      today: "2026-05-15",
    });
    expect(months.map((m) => m.month)).toEqual(["2026-03-01", "2026-04-01", "2026-05-01"]);
    const [march, april, may] = months;
    expect(march).toMatchObject({ bedsInService: 2, admissions: 1, exits: 0, utilizedNights: 23, availableNights: 62 });
    // 60 nights in April less 10 out of service; a retired bed counts for nothing.
    expect(april).toMatchObject({ availableNights: 50, bedsInService: 2, exits: 1, exitsPositiveHousing: 1, averageStayDays: 31 });
    expect(may).toMatchObject({ bedsInService: 5, totalBedsOverride: 5, occupancyRate: 0 });
    const [q1, q2] = quarterlyUtilization(months, [
      { entryDate: "2026-03-09", exitDate: "2026-04-09", enrolledInEducation: null, counts: ["positive_housing"], followUps: [{ dayOffset: 90, stillHoused: true }] },
    ], "2026-05-15");
    expect(q1).toMatchObject({ quarter: "Q1 2026", residentsServed: 1, exits: 0, positiveHousingRate: null });
    // Nobody was asked about education: a dash, not nought.
    expect(q2).toMatchObject({ quarter: "Q2 2026", exits: 1, positiveHousingRate: 1, educationRate: null, housedAt90Rate: 1 });
  });
});

describe("placing somebody in a bed", () => {
  it("takes the rent from the room when nobody says otherwise, and keeps an explicit nothing", async () => {
    const h = await house();
    const a = await place(await client(), h.beds["1A"]);
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.monthlyRent).toBe("450.00");
    const b = await place(await client(), h.beds["1B"], { monthlyRent: null });
    expect(b.body.monthlyRent).toBeNull();
  });

  it("leaves somebody already living there alone when the room's rate changes", async () => {
    const h = await house();
    const a = await place(await client(), h.beds["1A"]);
    const setup = await director.get(`/api/housing/sites/${h.siteId}/setup`);
    const changed = await director.patch(`/api/housing/rooms/${setup.body.rooms[0].id}`, { monthlyRent: "500.00" });
    expect(changed.status).toBe(200);
    const board = await boardOf(h.siteId);
    expect(board.beds.find((b: any) => b.bedId === h.beds["1A"]).monthlyRent).toBe("450.00");
    expect(board.beds.find((b: any) => b.bedId === h.beds["1B"]).roomMonthlyRent).toBe("500.00");
    // And the next person in is offered the new rate.
    const b = await place(await client(), h.beds["1B"]);
    expect(b.body.monthlyRent).toBe("500.00");
    expect(a.body.monthlyRent).toBe("450.00");
  });

  it("refuses a second placement overlapping the first, and a backdated one slotted inside it", async () => {
    const h = await house();
    expect((await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(30) })).status).toBe(201);
    const second = await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(10) });
    expect(second.status).toBe(409);
    const backdated = await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(60) });
    expect(backdated.status).toBe(409);
    // The clash doesn't say who: they may be on somebody else's caseload.
    expect(backdated.body.message).toMatch(/taken from/);
  });

  it("refuses a backdated placement inside a stay that has already ended", async () => {
    // Nobody is in the bed now, so only the dates can refuse it: a check
    // of open placements alone lets it in.
    const h = await house();
    const earlier = await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(60) });
    expect((await exit(earlier.body.id, { exitDate: isoDaysAgo(20) })).status).toBe(200);
    const inside = await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(40) });
    expect(inside.status).toBe(409);
    expect(inside.body.message).toBe(`That bed is taken from ${isoDaysAgo(60)} to ${isoDaysAgo(20)}.`);
  });

  it("frees the bed on the day the last resident left", async () => {
    const h = await house();
    const first = await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(30) });
    expect((await exit(first.body.id, { exitDate: isoDaysAgo(5) })).status).toBe(200);
    expect((await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(5) })).status).toBe(201);
  });

  it("puts one person in one bed at a time", async () => {
    const h = await house();
    const p = await client();
    expect((await place(p, h.beds["1A"])).status).toBe(201);
    const again = await place(p, h.beds["1B"]);
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/already placed/);
  });

  it("refuses a bed out of service, and a client who isn't enrolled now", async () => {
    const h = await house();
    const out = await director.post(`/api/housing/beds/${h.beds["1A"]}/outages`, { startsOn: isoDaysAgo(40), reason: "Window repair" });
    expect(out.status).toBe(201);
    expect((await place(await client(), h.beds["1A"])).status).toBe(409);
    expect((await boardOf(h.siteId)).beds.find((b: any) => b.bedId === h.beds["1A"])).toMatchObject({ offline: true, offlineReason: "Window repair" });

    const closed = await client();
    expect((await director.post(`/api/episodes/${closed.episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    const res = await place(closed, h.beds["1B"], {}, director);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/isn't enrolled/);
  });

  it("refuses a dropdown option from the wrong list, and a retired one", async () => {
    const h = await house();
    const wrong = await place(await client(), h.beds["1A"], { agreementId: positive });
    expect(wrong.status).toBe(422);
    const retired = (await admin.post("/api/admin/config/lists/housing_agreements/items", { label: unique("Old ") })).body.id;
    await admin.post(`/api/admin/config/items/${retired}/retire`);
    expect((await place(await client(), h.beds["1A"], { agreementId: retired })).status).toBe(422);
    expect((await place(await client(), h.beds["1A"], { agreementId: agreement })).status).toBe(201);
  });
});

describe("the board shows names only for clients the viewer can see", () => {
  it("shows somebody else's client's bed as taken, with nobody named", async () => {
    const h = await house();
    const mine = await client(chwId);
    const theirs = await client(otherChwId);
    await place(mine, h.beds["1A"]);
    await place(theirs, h.beds["1B"], {}, otherChw);
    const board = await boardOf(h.siteId, chw);
    const a = board.beds.find((b: any) => b.bedId === h.beds["1A"]);
    const b = board.beds.find((b: any) => b.bedId === h.beds["1B"]);
    expect(a).toMatchObject({ occupancy: "occupied", hidden: false, participantId: mine.participantId });
    expect(b).toMatchObject({ occupancy: "occupied", hidden: true, participantId: null, firstName: null, stayId: null, monthlyRent: null });
    // The director sees every client, so both are named.
    const all = await boardOf(h.siteId, director);
    expect(all.beds.every((x: any) => !x.hidden)).toBe(true);
    const list = (await chw.get(`/api/housing/sites/${h.siteId}/placements`)).body;
    expect(list.placements.map((p: any) => p.participantId)).toEqual([mine.participantId]);
    expect(list.notShown).toBe(1);
  });

  it("answers somebody else's placement as missing, read or written", async () => {
    const h = await house();
    const stay = (await place(await client(otherChwId), h.beds["1A"], {}, otherChw)).body;
    const read = await chw.get(`/api/housing/placements/${stay.id}`);
    const missing = await chw.get(`/api/housing/placements/00000000-0000-0000-0000-000000000000`);
    expect(read.status).toBe(404);
    expect(read.body).toEqual(missing.body);
    expect((await chw.patch(`/api/housing/placements/${stay.id}`, { monthlyRent: "1.00" })).status).toBe(404);
    expect((await exit(stay.id, {}, chw)).status).toBe(404);
    // And can't place somebody else's client at all.
    expect((await place(await client(otherChwId), h.beds["1B"], {}, chw)).status).toBe(404);
  });

  it("is closed to anybody without the bed board, and setting up the house to the case manager", async () => {
    const h = await house();
    expect((await intake.get(`/api/housing/sites/${h.siteId}/board`)).status).toBe(403);
    expect((await chw.post("/api/housing/sites", { name: unique("Nope ") })).status).toBe(403);
    expect((await chw.post(`/api/housing/beds/${h.beds["1A"]}/outages`, { startsOn: isoDaysAgo(1) })).status).toBe(403);
    // Billing sees the board and rent, and places nobody.
    expect((await billing.get(`/api/housing/sites/${h.siteId}/board`)).status).toBe(200);
    expect((await place(await client(), h.beds["1A"], {}, billing)).status).toBe(403);
  });
});

describe("changing, moving and ending a placement", () => {
  it("records the old rent beside the new one when it changes", async () => {
    const h = await house();
    const p = await client();
    const stay = (await place(p, h.beds["1A"])).body;
    const res = await chw.patch(`/api/housing/placements/${stay.id}`, { monthlyRent: "300.00" });
    expect(res.status).toBe(200);
    expect(res.body.monthlyRent).toBe("300.00");
    const [line] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, p.participantId), eq(auditLog.action, "housing.placement_changed")))
      .orderBy(desc(auditLog.createdAt));
    expect(line.detail).toBe("rent was 450.00, now 300.00");
  });

  it("moves somebody without restarting their placement", async () => {
    const h = await house([{ name: "1", beds: ["A"] }, { name: "2", beds: ["A", "B"] }]);
    const stay = (await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(100) })).body;
    const taken = (await place(await client(), h.beds["2B"])).body;
    expect((await chw.post(`/api/housing/placements/${stay.id}/move`, { bedId: h.beds["2B"] })).status).toBe(409);
    const moved = await chw.post(`/api/housing/placements/${stay.id}/move`, { bedId: h.beds["2A"] });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ bedId: h.beds["2A"], entryDate: isoDaysAgo(100) });
    const detail = (await chw.get(`/api/housing/placements/${stay.id}`)).body;
    expect(detail.nights).toBe(100);
    expect(detail.reviews[0]).toMatchObject({ dayOffset: 90, due: true });
    expect(taken.bedId).toBe(h.beds["2B"]);
  });

  it("needs a current outcome from the exit outcomes list to record an exit", async () => {
    const h = await house();
    const stay = (await place(await client(), h.beds["1A"])).body;
    expect((await exit(stay.id, { exitOutcomeId: agreement })).status).toBe(422);
    const old = (await admin.post("/api/admin/config/lists/housing_exit_outcomes/items", { label: unique("Old "), exitCounts: [] })).body.id;
    await admin.post(`/api/admin/config/items/${old}/retire`);
    expect((await exit(stay.id, { exitOutcomeId: old })).status).toBe(422);
    expect((await exit(stay.id, { exitDate: isoDaysAgo(31) })).status).toBe(422);
    const ok = await exit(stay.id, { exitOutcomeId: jail, terminated: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ state: "terminated", exitDate: isoDaysAgo(1) });
    expect((await exit(stay.id)).status).toBe(409);
    // The bed reads as free once they've gone.
    expect((await boardOf(h.siteId)).beds.find((b: any) => b.bedId === h.beds["1A"]).occupancy).toBe("vacant");
  });

  it("holds a bed and brings them back, but not after they've left", async () => {
    const h = await house();
    const stay = (await place(await client(), h.beds["1A"])).body;
    expect((await chw.patch(`/api/housing/placements/${stay.id}`, { state: "on_hold" })).status).toBe(200);
    expect((await boardOf(h.siteId)).beds.find((b: any) => b.bedId === h.beds["1A"]).occupancy).toBe("on_hold");
    await exit(stay.id);
    expect((await chw.patch(`/api/housing/placements/${stay.id}`, { state: "active" })).status).toBe(409);
  });

  it("voids a placement entered in error: off the board and the figures, the row kept", async () => {
    const h = await house();
    const stay = (await place(await client(), h.beds["1A"])).body;
    const res = await chw.post(`/api/housing/placements/${stay.id}/void`, { reason: "Wrong client" });
    expect(res.status).toBe(200);
    expect((await boardOf(h.siteId)).beds.find((b: any) => b.bedId === h.beds["1A"]).occupancy).toBe("vacant");
    expect((await director.get(`/api/housing/sites/${h.siteId}/utilization`)).body.monthly).toEqual([]);
    const [row] = await db.select().from(housingStays).where(eq(housingStays.id, stay.id));
    expect(row.voidReason).toBe("Wrong client");
    expect((await place(await client(), h.beds["1A"])).status).toBe(201);
  });
});

describe("reviews and follow-up calls, derived from the dates", () => {
  it("dates the reviews from move-in, and moves them when move-in is corrected", async () => {
    const h = await house();
    const stay = (await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(100) })).body;
    let detail = (await chw.get(`/api/housing/placements/${stay.id}`)).body;
    expect(detail.reviews.map((r: any) => [r.dayOffset, r.dueOn, r.due])).toEqual([
      [90, isoDaysAgo(10), true],
      [180, isoDaysAgo(-80), false],
    ]);
    expect((await boardOf(h.siteId)).due.reviews.map((r: any) => r.stayId)).toContain(stay.id);
    await chw.patch(`/api/housing/placements/${stay.id}`, { entryDate: isoDaysAgo(50) });
    detail = (await chw.get(`/api/housing/placements/${stay.id}`)).body;
    expect(detail.reviews[0]).toMatchObject({ dueOn: isoDaysAgo(-40), due: false });
    expect((await boardOf(h.siteId)).due.reviews.map((r: any) => r.stayId)).not.toContain(stay.id);
  });

  it("records a review with what came of it, once, and takes it off the due list", async () => {
    const h = await house();
    const stay = (await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(100) })).body;
    const review = (body: Record<string, unknown>) => chw.post(`/api/housing/placements/${stay.id}/reviews`, { dayOffset: 90, completedOn: isoDaysAgo(0), ...body });
    expect((await review({ note: " " })).status).toBe(400);
    expect((await review({ note: "Settling in; agreed a budget." })).status).toBe(201);
    expect((await review({ note: "Again" })).status).toBe(409);
    const detail = (await chw.get(`/api/housing/placements/${stay.id}`)).body;
    expect(detail.reviews[0]).toMatchObject({ due: false, record: { note: "Settling in; agreed a budget." } });
    expect((await boardOf(h.siteId)).due.reviews.map((r: any) => r.stayId)).not.toContain(stay.id);
  });

  it("schedules the 30/60/90-day calls from the exit, and counts the 90-day one in the figures", async () => {
    const h = await house();
    const stay = (await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(200) })).body;
    expect((await chw.post(`/api/housing/placements/${stay.id}/follow-ups`, { dayOffset: 30, completedOn: isoDaysAgo(0), stillHoused: true })).status).toBe(409);
    await exit(stay.id, { exitDate: isoDaysAgo(95) });
    const due = (await boardOf(h.siteId)).due.followUps.filter((f: any) => f.stayId === stay.id);
    expect(due.map((f: any) => f.dayOffset)).toEqual([30, 60, 90]);
    // A review of somebody who's left isn't work; the 180-day one never fell due in the stay.
    const detail = (await chw.get(`/api/housing/placements/${stay.id}`)).body;
    expect(detail.reviews.map((r: any) => [r.dayOffset, r.due])).toEqual([[90, false]]);
    const call = await chw.post(`/api/housing/placements/${stay.id}/follow-ups`, { dayOffset: 90, completedOn: isoDaysAgo(0), stillHoused: false });
    expect(call.status).toBe(201);
    const q = (await director.get(`/api/housing/sites/${h.siteId}/utilization`)).body.quarterly;
    const exitedIn = q.find((x: any) => x.start <= isoDaysAgo(95) && x.end >= isoDaysAgo(95));
    expect(exitedIn).toMatchObject({ exits: 1, positiveHousingRate: 1, housedAt90Rate: 0 });
    // Voided, it no longer counts.
    await chw.post(`/api/housing/placement-follow-ups/${call.body.id}/void`, { reason: "Wrong person" });
    const after = (await director.get(`/api/housing/sites/${h.siteId}/utilization`)).body.quarterly;
    expect(after.find((x: any) => x.start === exitedIn.start).housedAt90Rate).toBeNull();
  });
});

describe("setting up the house", () => {
  it("won't retire a bed, a room or a house with somebody in it", async () => {
    const h = await house();
    const stay = (await place(await client(), h.beds["1A"])).body;
    const setup = (await director.get(`/api/housing/sites/${h.siteId}/setup`)).body;
    expect((await director.patch(`/api/housing/beds/${h.beds["1A"]}`, { active: false })).status).toBe(409);
    expect((await director.patch(`/api/housing/rooms/${setup.rooms[0].id}`, { active: false })).status).toBe(409);
    expect((await director.patch(`/api/housing/sites/${h.siteId}`, { active: false })).status).toBe(409);
    expect((await director.patch(`/api/housing/beds/${h.beds["1B"]}`, { active: false })).status).toBe(200);
    expect((await boardOf(h.siteId)).beds.map((b: any) => b.bedId)).toEqual([h.beds["1A"]]);
    await exit(stay.id);
    expect((await director.patch(`/api/housing/beds/${h.beds["1A"]}`, { active: false })).status).toBe(200);
  });

  it("refuses two rooms of one name in a house, and two beds of one label in a room", async () => {
    const h = await house();
    expect((await director.post("/api/housing/rooms", { siteId: h.siteId, name: "1", bedLabels: ["A"] })).status).toBe(409);
    expect((await director.post("/api/housing/rooms", { siteId: h.siteId, name: "2", bedLabels: ["A", "a"] })).status).toBe(422);
    const setup = (await director.get(`/api/housing/sites/${h.siteId}/setup`)).body;
    expect((await director.post(`/api/housing/rooms/${setup.rooms[0].id}/beds`, { label: "b" })).status).toBe(409);
    expect((await director.post(`/api/housing/rooms/${setup.rooms[0].id}/beds`, { label: "C" })).status).toBe(201);
  });

  it("takes an outage's nights out of what was available, and a hand-set count overrides", async () => {
    const h = await house([{ name: "1", beds: ["A"] }]);
    await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(5) });
    const month = `${isoDaysAgo(0).slice(0, 7)}-01`;
    let u = (await director.get(`/api/housing/sites/${h.siteId}/utilization`)).body.monthly.at(-1);
    expect(u.bedsInService).toBe(1);
    const saved = await director.put("/api/housing/month-notes", { siteId: h.siteId, month, narrative: "Inspection month", totalBedsOverride: 3 });
    expect(saved.status).toBe(200);
    u = (await director.get(`/api/housing/sites/${h.siteId}/utilization`)).body.monthly.at(-1);
    expect(u).toMatchObject({ bedsInService: 3, totalBedsOverride: 3, narrative: "Inspection month" });
    expect((await chw.put("/api/housing/month-notes", { siteId: h.siteId, month, narrative: "x" })).status).toBe(403);
  });
});

describe("exit outcomes are a Settings list that says what each counts as", () => {
  it("keeps what an outcome counts as, refuses it on other lists, and audits a change", async () => {
    const id = (await admin.post("/api/admin/config/lists/housing_exit_outcomes/items", { label: unique("Family "), exitCounts: ["family_reunification", "positive_housing"] })).body.id;
    expect((await admin.post("/api/admin/config/lists/housing_agreements/items", { label: unique("X "), exitCounts: ["employment"] })).status).toBe(422);
    const changed = await admin.patch(`/api/admin/config/items/${id}`, { exitCounts: ["employment"] });
    expect(changed.status).toBe(200);
    expect(changed.body.exitCounts).toEqual(["employment"]);
    const [line] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, id), eq(auditLog.action, "config.item_changed")));
    expect(line.detail).toMatch(/was counts as family reunification, positive housing, now counts as employment/);
  });
});

describe("the placements spreadsheet", () => {
  it("is by permission, scoped to who the exporter can see, formula-safe, without notes, and audited", async () => {
    const h = await house([{ name: "1", beds: ["A", "B", "C"] }]);
    const narrow = await staffWith(db, ["participants.read.own", "notes.write", "housing.export", "housing.beds.view"]);
    await place(await client(), h.beds["1A"], { notes: "Private note" });
    await place(await client(otherChwId), h.beds["1B"], {}, otherChw);
    await place(await admit(db, { workerId: narrow.id, actorId: directorId, startDate: isoDaysAgo(400) }), h.beds["1C"], {}, director);
    const range = { siteId: h.siteId, from: isoDaysAgo(60), to: isoDaysAgo(0) };
    expect((await chw.post("/api/housing/placements-export", range)).status).toBe(403);
    const all = await director.post("/api/housing/placements-export", range);
    expect(all.status).toBe(200);
    expect(String(all.body).trim().split("\n")).toHaveLength(4);
    expect(String(all.body)).not.toContain("Private note");
    expect(String(all.body).split("\n")[0]).toContain("Bed type,Client ID,Last name,First name,Date of birth,Medi-Cal CIN,External ID,Moved in");
    expect(String(all.body).split("\n")[1]).toMatch(/,NMBM-\d{4,},/);
    // An exporter who sees only their own caseload gets only that.
    const theirs = await (await signIn(app, narrow.email)).post("/api/housing/placements-export", range);
    expect(String(theirs.body).trim().split("\n")).toHaveLength(2);
    const [line] = await db.select().from(auditLog).where(eq(auditLog.action, "housing.placements_exported")).orderBy(desc(auditLog.createdAt));
    expect(line.detail).toMatch(/1 rows$/);
  });

  it("blanks the External ID for an exporter who may not see it, keeping the column", async () => {
    const h = await house();
    const p = await client();
    expect((await director.patch(`/api/participants/${p.participantId}/details`, { externalId: "EXT-BED" })).status).toBe(200);
    await place(p, h.beds["1A"]);
    const range = { siteId: h.siteId, from: isoDaysAgo(60), to: isoDaysAgo(0) };
    expect(String((await director.post("/api/housing/placements-export", range)).body)).toContain(",EXT-BED,");
    const blind = await staffWith(db, ["participants.read.all", "housing.export", "housing.beds.view"]);
    const [header, row] = String((await (await signIn(app, blind.email)).post("/api/housing/placements-export", range)).body).trim().split("\n");
    expect(header).toContain(",External ID,");
    expect(row).not.toContain("EXT-BED");
    expect(row!.split(",")).toHaveLength(header!.split(",").length);
  });

  it("keeps a typed formula from running in the spreadsheet", async () => {
    const h = await house();
    const label = `=HYPERLINK("x")${unique("")}`;
    const evil = (await admin.post("/api/admin/config/lists/housing_agreements/items", { label })).body.id;
    await place(await client(), h.beds["1A"], { agreementId: evil });
    const res = await director.post("/api/housing/placements-export", { siteId: h.siteId, from: isoDaysAgo(60), to: isoDaysAgo(0) });
    expect(String(res.body)).toContain(`'=HYPERLINK`);
  });
});

describe("on the client's record", () => {
  it("lists their placements to anyone who can open the record, and nobody else", async () => {
    const h = await house();
    const p = await client();
    await place(p, h.beds["1A"]);
    const res = await chw.get(`/api/participants/${p.participantId}/housing-placements`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ roomName: "1", bedLabel: "A", monthlyRent: "450.00" });
    expect((await otherChw.get(`/api/participants/${p.participantId}/housing-placements`)).status).toBe(404);
  });
});

describe("bed types: emergency, transitional, interim", () => {
  const typeOf = async (siteId: string, bedId: string) => (await boardOf(siteId, director)).beds.find((b: any) => b.bedId === bedId).bedType;
  const stayType = async (id: string) => (await director.get(`/api/housing/placements/${id}`)).body.bedType;

  it("sets every bed when the room is made, interim when nobody says, and refuses anything else", async () => {
    const h = await house([
      { name: "1", beds: ["A", "B"], bedType: "emergency" },
      { name: "2", beds: ["A"] },
    ]);
    expect(await typeOf(h.siteId, h.beds["1A"])).toBe("emergency");
    expect(await typeOf(h.siteId, h.beds["1B"])).toBe("emergency");
    expect(await typeOf(h.siteId, h.beds["2A"])).toBe("interim");
    const bad = await director.post("/api/housing/rooms", { siteId: h.siteId, name: "3", bedLabels: ["A"], bedType: "permanent" });
    expect(bad.status).toBe(400);
    const added = await director.post(`/api/housing/rooms/${(await director.get(`/api/housing/sites/${h.siteId}/setup`)).body.rooms[0].id}/beds`, { label: "C", bedType: "transitional" });
    expect(added.status).toBe(201);
    expect(added.body.bedType).toBe("transitional");
  });

  it("is set up by whoever sets the house up, and nobody else", async () => {
    const h = await house();
    expect((await chw.patch(`/api/housing/beds/${h.beds["1A"]}`, { bedType: "emergency" })).status).toBe(403);
    const room = (await director.get(`/api/housing/sites/${h.siteId}/setup`)).body.rooms[0].id;
    expect((await chw.patch(`/api/housing/rooms/${room}`, { bedType: "emergency" })).status).toBe(403);
    expect(await typeOf(h.siteId, h.beds["1A"])).toBe("interim");
  });

  it("goes with the placement: a stay that's over keeps its type, whoever is in the bed now follows it", async () => {
    const h = await house([{ name: "1", beds: ["A"], bedType: "emergency" }]);
    const before = await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(60) });
    expect(before.body.bedType).toBe("emergency");
    expect((await exit(before.body.id, { exitDate: isoDaysAgo(20) })).status).toBe(200);
    const now = await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(10) });

    const changed = await director.patch(`/api/housing/beds/${h.beds["1A"]}`, { bedType: "transitional" });
    expect(changed.status).toBe(200);
    expect(await stayType(before.body.id)).toBe("emergency");
    expect(await stayType(now.body.id)).toBe("transitional");
    const [line] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, h.beds["1A"]), eq(auditLog.action, "housing.bed_changed"))).orderBy(desc(auditLog.createdAt)).limit(1);
    expect(line.detail).toContain("was emergency, now transitional");
  });

  it("sets a whole room at once, leaving retired beds as they were", async () => {
    const h = await house([{ name: "1", beds: ["A", "B", "C"] }]);
    expect((await director.patch(`/api/housing/beds/${h.beds["1C"]}`, { active: false })).status).toBe(200);
    const inA = await place(await client(), h.beds["1A"]);
    const room = (await director.get(`/api/housing/sites/${h.siteId}/setup`)).body.rooms[0];
    const res = await director.patch(`/api/housing/rooms/${room.id}`, { bedType: "emergency" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const beds = (await director.get(`/api/housing/sites/${h.siteId}/setup`)).body.rooms[0].beds;
    expect(Object.fromEntries(beds.map((b: any) => [b.label, b.bedType]))).toEqual({ A: "emergency", B: "emergency", C: "interim" });
    expect(await stayType(inA.body.id)).toBe("emergency");
    const [line] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, room.id), eq(auditLog.action, "housing.room_changed"))).orderBy(desc(auditLog.createdAt)).limit(1);
    expect(line.detail).toBe("beds A, B now emergency");
  });

  it("is the new bed's type after a move", async () => {
    const h = await house([
      { name: "1", beds: ["A"], bedType: "emergency" },
      { name: "2", beds: ["A"], bedType: "transitional" },
    ]);
    const s = await place(await client(), h.beds["1A"]);
    expect((await chw.post(`/api/housing/placements/${s.body.id}/move`, { bedId: h.beds["2A"] })).status).toBe(200);
    expect(await stayType(s.body.id)).toBe("transitional");
  });

  it("splits the figures by type, without the house's hand-set bed count", async () => {
    const h = await house([
      { name: "1", beds: ["A", "B"], bedType: "emergency" },
      { name: "2", beds: ["A", "B", "C"], bedType: "transitional" },
    ]);
    const entryDate = isoDaysAgo(0);
    await place(await client(), h.beds["1A"], { entryDate });
    await place(await client(), h.beds["2A"], { entryDate });
    await place(await client(), h.beds["2B"], { entryDate });
    const month = `${entryDate.slice(0, 7)}-01`;
    expect((await director.put("/api/housing/month-notes", { siteId: h.siteId, month, totalBedsOverride: 9 })).status).toBe(200);
    const last = (r: any) => r.body.monthly.find((m: any) => m.month === month);
    const all = await director.get(`/api/housing/sites/${h.siteId}/utilization`);
    expect(last(all)).toMatchObject({ bedsInService: 9, admissions: 3 });
    const emergency = await director.get(`/api/housing/sites/${h.siteId}/utilization?type=emergency`);
    expect(last(emergency)).toMatchObject({ bedsInService: 2, admissions: 1, totalBedsOverride: null });
    const transitional = await director.get(`/api/housing/sites/${h.siteId}/utilization?type=transitional`);
    expect(last(transitional)).toMatchObject({ bedsInService: 3, admissions: 2, totalBedsOverride: null });
    expect((await director.get(`/api/housing/sites/${h.siteId}/utilization?type=permanent`)).status).toBe(400);
  });

  it("is a column in the spreadsheet and in reports, as placed", async () => {
    const h = await house([{ name: "1", beds: ["A"], bedType: "emergency" }]);
    const s = await place(await client(), h.beds["1A"], { entryDate: isoDaysAgo(20) });
    expect((await exit(s.body.id, { exitDate: isoDaysAgo(10) })).status).toBe(200);
    expect((await director.patch(`/api/housing/beds/${h.beds["1A"]}`, { bedType: "interim" })).status).toBe(200);
    const csv = await director.post("/api/housing/placements-export", { siteId: h.siteId, from: isoDaysAgo(30), to: isoDaysAgo(0) });
    const [header, row] = String(csv.body).trim().split("\n");
    expect(header.split(",")[3]).toBe("Bed type");
    expect(row.split(",")[3]).toBe("Emergency");
    // A row the previous release wrote, with no type of its own, reads as its bed.
    await db.update(housingStays).set({ bedType: null }).where(eq(housingStays.id, s.body.id));
    expect(await stayType(s.body.id)).toBe("interim");
  });
});
