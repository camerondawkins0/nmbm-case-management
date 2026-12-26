import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { SCHEDULE_DAYS_AHEAD } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, isoDaysAgo } from "./support/fixtures.js";

// Today's appointments and rides: the next week, and past ones nobody has
// said the outcome of.

let app: FastifyInstance;
let db: Db;
let director: Client;
let directorId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
});
afterAll(async () => app?.close());

type Item = { id: string; participantId: string; entry: string; day: string; rides?: { id: string }[]; workerId: string; firstName: string };
type Schedule = { upcoming: Item[]; outcomesDue: Item[] };

const inDays = (n: number) => isoDaysAgo(-n);
const scheduleOf = async (as: Client): Promise<Schedule> => (await as.get("/api/dashboard")).body.schedule;
const ids = (items: { id: string }[]) => items.map((i) => i.id);

// A worker of their own for each test, so the lists hold only what it made.
async function worker() {
  const user = await staff(db, "community_health_worker");
  return { id: user.id, as: await signIn(app, user.email) };
}
const client = (workerId: string) => admit(db, { workerId, actorId: directorId, startDate: isoDaysAgo(60) });
async function book(as: Client, participantId: string, day: string, extra: object = {}): Promise<string> {
  const res = await as.post(`/api/participants/${participantId}/appointments`, {
    kind: "medical",
    appointmentDate: day,
    withWhom: "Sample Clinic",
    ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.id;
}
async function ride(as: Client, participantId: string, day: string, extra: object = {}): Promise<string> {
  const res = await as.post(`/api/participants/${participantId}/rides`, {
    kind: "nmbm_vehicle",
    rideDate: day,
    fromAddress: "9 Home Ave",
    toAddress: "1 Example St",
    roundTrip: false,
    ...extra,
  });
  expect(res.status).toBe(201);
  return res.body.id;
}

describe("what's on Today", () => {
  it("lists today through a week ahead, soonest first, and past ones with no outcome, oldest first", async () => {
    const w = await worker();
    const p = await client(w.id);
    const last = await book(w.as, p.participantId, inDays(SCHEDULE_DAYS_AHEAD));
    await book(w.as, p.participantId, inDays(SCHEDULE_DAYS_AHEAD + 1));
    await ride(w.as, p.participantId, inDays(SCHEDULE_DAYS_AHEAD + 1));
    const afternoon = await book(w.as, p.participantId, inDays(0), { startTime: "14:30" });
    const morning = await book(w.as, p.participantId, inDays(0), { startTime: "09:00" });
    const lone = await ride(w.as, p.participantId, inDays(2));
    const yesterday = await book(w.as, p.participantId, isoDaysAgo(1));
    const old = await ride(w.as, p.participantId, isoDaysAgo(40));

    const { upcoming, outcomesDue } = await scheduleOf(w.as);
    expect(ids(upcoming)).toEqual([morning, afternoon, lone, last]);
    expect(ids(outcomesDue)).toEqual([old, yesterday]);
    expect(upcoming[0]).toMatchObject({ entry: "appointment", participantId: p.participantId, workerId: w.id, withWhom: "Sample Clinic", time: "09:00" });
    expect(upcoming[0]!.firstName).toBeTruthy();
    expect(outcomesDue[0]).toMatchObject({ entry: "ride", toAddress: "1 Example St" });
  });

  it("drops one once its outcome is recorded or it's voided, and brings back one taken back", async () => {
    const w = await worker();
    const p = await client(w.id);
    const past = await book(w.as, p.participantId, isoDaysAgo(2));
    const pastRide = await ride(w.as, p.participantId, isoDaysAgo(2));
    const ahead = await book(w.as, p.participantId, inDays(2));
    const aheadRide = await ride(w.as, p.participantId, inDays(3));
    const mistake = await book(w.as, p.participantId, isoDaysAgo(2));
    const mistakenRide = await ride(w.as, p.participantId, inDays(1));

    await w.as.post(`/api/appointments/${past}/outcome`, { outcome: "kept" });
    await w.as.post(`/api/rides/${pastRide}/outcome`, { outcome: "completed" });
    await w.as.post(`/api/appointments/${ahead}/outcome`, { outcome: "canceled" });
    await w.as.post(`/api/rides/${aheadRide}/outcome`, { outcome: "canceled" });
    await w.as.post(`/api/appointments/${mistake}/void`, { reason: "Entered twice" });
    await w.as.post(`/api/rides/${mistakenRide}/void`, { reason: "Entered twice" });
    expect(await scheduleOf(w.as)).toEqual({ upcoming: [], outcomesDue: [] });

    await w.as.post(`/api/appointments/${past}/outcome`, { outcome: null });
    expect(ids((await scheduleOf(w.as)).outcomesDue)).toEqual([past]);
  });

  it("puts a ride on its appointment's line, but on its own when the appointment is off or on another day", async () => {
    const w = await worker();
    const p = await client(w.id);
    const appointmentId = await book(w.as, p.participantId, inDays(3), { startTime: "10:00" });
    const there = await ride(w.as, p.participantId, inDays(3), { appointmentId });
    const dayBefore = await ride(w.as, p.participantId, inDays(2), { appointmentId });

    const before = (await scheduleOf(w.as)).upcoming;
    expect(ids(before)).toEqual([dayBefore, appointmentId]);
    expect(ids(before[1]!.rides!)).toEqual([there]);

    await w.as.post(`/api/appointments/${appointmentId}/outcome`, { outcome: "canceled" });
    expect(ids((await scheduleOf(w.as)).upcoming)).toEqual([dayBefore, there]);
  });
});

describe("whose they are", () => {
  it("is the reader's own caseload, a secondary's too, and everyone's for a supervisor", async () => {
    const w = await worker();
    const second = await worker();
    const outsider = await worker();
    const p = await client(w.id);
    const ahead = await book(w.as, p.participantId, inDays(1));
    const past = await book(w.as, p.participantId, isoDaysAgo(1));

    expect(await scheduleOf(outsider.as)).toEqual({ upcoming: [], outcomesDue: [] });
    expect(await scheduleOf(second.as)).toEqual({ upcoming: [], outcomesDue: [] });
    expect((await director.put(`/api/participants/${p.participantId}/secondary-assignment`, { workerId: second.id })).status).toBe(200);
    for (const as of [w.as, second.as, director]) {
      const { upcoming, outcomesDue } = await scheduleOf(as);
      expect(ids(upcoming)).toContain(ahead);
      expect(ids(outcomesDue)).toContain(past);
    }
  });

  it("leaves out clients whose stay has ended, for the supervisor too", async () => {
    const w = await worker();
    const p = await client(w.id);
    const ahead = await book(w.as, p.participantId, inDays(1));
    const past = await book(w.as, p.participantId, isoDaysAgo(1));
    expect((await director.post(`/api/episodes/${p.episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    expect(await scheduleOf(w.as)).toEqual({ upcoming: [], outcomesDue: [] });
    const all = await scheduleOf(director);
    expect(ids(all.upcoming)).not.toContain(ahead);
    expect(ids(all.outcomesDue)).not.toContain(past);
  });

  it("is only for people who record them, and asks each only for the outcomes they can record", async () => {
    const w = await worker();
    const p = await client(w.id);
    const appointmentAhead = await book(w.as, p.participantId, inDays(1));
    const appointmentPast = await book(w.as, p.participantId, isoDaysAgo(1));
    const ridePast = await ride(w.as, p.participantId, isoDaysAgo(1));

    const qa = await signIn(app, (await staff(db, "quality_assurance_coordinator")).email);
    expect(await scheduleOf(qa)).toBeNull();

    const drives = await signIn(app, (await staffWith(db, ["participants.read.all", "transportation.write"])).email);
    const forDriver = await scheduleOf(drives);
    expect(ids(forDriver.upcoming)).toContain(appointmentAhead);
    expect(ids(forDriver.outcomesDue)).toContain(ridePast);
    expect(ids(forDriver.outcomesDue)).not.toContain(appointmentPast);

    const books = await signIn(app, (await staffWith(db, ["participants.read.all", "appointments.write"])).email);
    const forBooker = await scheduleOf(books);
    expect(ids(forBooker.outcomesDue)).toContain(appointmentPast);
    expect(ids(forBooker.outcomesDue)).not.toContain(ridePast);
  });
});
