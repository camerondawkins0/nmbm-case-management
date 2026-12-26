import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { SCHEDULE_DAYS } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, isoDaysAgo } from "./support/fixtures.js";

// Today's appointments: the week ahead, and past ones nobody has said the
// outcome of.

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

type Item = { id: string; participantId: string; day: string; rides?: { id: string }[]; workerId: string; firstName: string };
type Schedule = { from: string; to: string; upcoming: Item[]; past: Item[] };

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

const empty = { from: inDays(0), to: inDays(SCHEDULE_DAYS - 1), upcoming: [], past: [] };

describe("what's on Today", () => {
  it("lists a week counting today, soonest first, with the days it covers, and past ones with no outcome, oldest first", async () => {
    const w = await worker();
    const p = await client(w.id);
    const last = await book(w.as, p.participantId, inDays(SCHEDULE_DAYS - 1));
    await book(w.as, p.participantId, inDays(SCHEDULE_DAYS));
    const afternoon = await book(w.as, p.participantId, inDays(0), { startTime: "14:30" });
    const morning = await book(w.as, p.participantId, inDays(0), { startTime: "09:00" });
    const untimed = await book(w.as, p.participantId, inDays(0));
    const yesterday = await book(w.as, p.participantId, isoDaysAgo(1));
    const old = await book(w.as, p.participantId, isoDaysAgo(40));

    const { from, to, upcoming, past } = await scheduleOf(w.as);
    expect([from, to]).toEqual([inDays(0), inDays(6)]);
    expect(ids(upcoming)).toEqual([untimed, morning, afternoon, last]);
    expect(ids(past)).toEqual([old, yesterday]);
    expect(upcoming[1]).toMatchObject({ participantId: p.participantId, workerId: w.id, withWhom: "Sample Clinic", time: "09:00" });
    expect(upcoming[1]!.firstName).toBeTruthy();
  });

  it("drops one once its outcome is recorded or it's voided, and brings back one taken back", async () => {
    const w = await worker();
    const p = await client(w.id);
    const past = await book(w.as, p.participantId, isoDaysAgo(2));
    const ahead = await book(w.as, p.participantId, inDays(2));
    const mistake = await book(w.as, p.participantId, isoDaysAgo(2));

    await w.as.post(`/api/appointments/${past}/outcome`, { outcome: "kept" });
    await w.as.post(`/api/appointments/${ahead}/outcome`, { outcome: "canceled" });
    await w.as.post(`/api/appointments/${mistake}/void`, { reason: "Entered twice" });
    expect(await scheduleOf(w.as)).toEqual(empty);

    await w.as.post(`/api/appointments/${past}/outcome`, { outcome: null });
    expect(ids((await scheduleOf(w.as)).past)).toEqual([past]);
  });

  it("says the rides still to come on their appointment's line, and lists no ride by itself", async () => {
    const w = await worker();
    const p = await client(w.id);
    const appointmentId = await book(w.as, p.participantId, inDays(3), { startTime: "10:00" });
    const other = await book(w.as, p.participantId, inDays(4));
    const there = await ride(w.as, p.participantId, inDays(3), { appointmentId });
    const dayBefore = await ride(w.as, p.participantId, inDays(2), { appointmentId });
    await ride(w.as, p.participantId, isoDaysAgo(1), { appointmentId });
    const off = await ride(w.as, p.participantId, inDays(3), { appointmentId });
    await w.as.post(`/api/rides/${off}/outcome`, { outcome: "canceled" });
    const mistake = await ride(w.as, p.participantId, inDays(3), { appointmentId });
    await w.as.post(`/api/rides/${mistake}/void`, { reason: "Entered twice" });
    await ride(w.as, p.participantId, inDays(1));
    await ride(w.as, p.participantId, isoDaysAgo(1));

    const { upcoming, past } = await scheduleOf(w.as);
    expect(ids(upcoming)).toEqual([appointmentId, other]);
    expect(ids(upcoming[0]!.rides!)).toEqual([dayBefore, there]);
    expect(upcoming[1]!.rides).toEqual([]);
    expect(past).toEqual([]);
  });
});

describe("whose they are", () => {
  it("is the reader's own caseload, a secondary's too, and everyone's for a supervisor", async () => {
    const w = await worker();
    const second = await worker();
    const outsider = await worker();
    const p = await client(w.id);
    const ahead = await book(w.as, p.participantId, inDays(1));
    const gone = await book(w.as, p.participantId, isoDaysAgo(1));

    expect(await scheduleOf(outsider.as)).toEqual(empty);
    expect(await scheduleOf(second.as)).toEqual(empty);
    expect((await director.put(`/api/participants/${p.participantId}/secondary-assignment`, { workerId: second.id })).status).toBe(200);
    for (const as of [w.as, second.as, director]) {
      const { upcoming, past } = await scheduleOf(as);
      expect(ids(upcoming)).toContain(ahead);
      expect(ids(past)).toContain(gone);
    }
  });

  it("leaves out clients whose stay has ended, for the supervisor too", async () => {
    const w = await worker();
    const p = await client(w.id);
    const ahead = await book(w.as, p.participantId, inDays(1));
    const gone = await book(w.as, p.participantId, isoDaysAgo(1));
    expect((await director.post(`/api/episodes/${p.episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    expect(await scheduleOf(w.as)).toEqual(empty);
    const all = await scheduleOf(director);
    expect(ids(all.upcoming)).not.toContain(ahead);
    expect(ids(all.past)).not.toContain(gone);
  });

  it("is only for people who record appointments", async () => {
    const qa = await signIn(app, (await staff(db, "quality_assurance_coordinator")).email);
    expect(await scheduleOf(qa)).toBeNull();
    const drives = await signIn(app, (await staffWith(db, ["participants.read.all", "transportation.write"])).email);
    expect(await scheduleOf(drives)).toBeNull();
    const books = await signIn(app, (await staffWith(db, ["participants.read.all", "appointments.write"])).email);
    expect(await scheduleOf(books)).not.toBeNull();
  });
});
