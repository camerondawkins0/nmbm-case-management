import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { appointments, auditLog, documents, financialAssistance, rides } from "@nmbm/db";
import { and, desc, eq } from "drizzle-orm";
import { addDays, arrangementState, nextFreeWeek, REPEAT_MOST, repeatDays, sameAppointmentOn } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, admit, isoDaysAgo, unique } from "./support/fixtures.js";

// The record's Appointments, Transportation and Financial assistance tabs.

let app: FastifyInstance;
let db: Db;
let director: Client;
let directorId: string;
let chw: Client;
let chwId: string;
let otherChw: Client;
let intern: Client;
let internId: string;
let billing: Client;
let qa: Client;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  const c = await staff(db, "community_health_worker");
  chwId = c.id;
  chw = await signIn(app, c.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
  const i = await staff(db, "apcc_acsw_intern");
  internId = i.id;
  intern = await signIn(app, i.email);
  billing = await signIn(app, (await staff(db, "billing_coordinator")).email);
  qa = await signIn(app, (await staff(db, "quality_assurance_coordinator")).email);
});
afterAll(async () => app?.close());

type Ids = { participantId: string; episodeId: string };
const client = (workerId = chwId) => admit(db, { workerId, actorId: directorId, startDate: isoDaysAgo(60) });
const lastAudit = async (participantId: string, action: string) =>
  (
    await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, participantId), eq(auditLog.action, action)))
      .orderBy(desc(auditLog.createdAt))
      .limit(1)
  )[0];

const appointment = { kind: "medical", appointmentDate: isoDaysAgo(3), startTime: "14:30", withWhom: "Sample Clinic", location: "1 Example St" };
const ride = { kind: "shared_ride", rideDate: isoDaysAgo(3), pickupTime: "13:45", fromAddress: "9 Home Ave", toAddress: "1 Example St", roundTrip: true, price: "18.50" };
const help = { kind: "utilities", givenDate: isoDaysAgo(3), amount: "120.10", paidTo: "Example Power", method: "check", reference: "1042" };

const addAppointment = (p: Ids, extra: object = {}, as: Client = chw) => as.post(`/api/participants/${p.participantId}/appointments`, { ...appointment, ...extra });
const addRide = (p: Ids, extra: object = {}, as: Client = chw) => as.post(`/api/participants/${p.participantId}/rides`, { ...ride, ...extra });
const addHelp = (p: Ids, extra: object = {}, as: Client = chw) => as.post(`/api/participants/${p.participantId}/financial-assistance`, { ...help, ...extra });
const listAppointments = async (p: Ids, as: Client = chw) => (await as.get(`/api/participants/${p.participantId}/appointments`)).body;
const listRides = async (p: Ids, as: Client = chw) => (await as.get(`/api/participants/${p.participantId}/rides`)).body;
const listHelp = async (p: Ids, as: Client = chw) => (await as.get(`/api/participants/${p.participantId}/financial-assistance`)).body;

describe("where an appointment or ride stands, derived from its day", () => {
  it("is coming up, today, waiting to be told, or what somebody said", () => {
    expect(arrangementState("2026-03-02", null, "2026-03-01")).toBe("upcoming");
    expect(arrangementState("2026-03-01", null, "2026-03-01")).toBe("today");
    expect(arrangementState("2026-02-28", null, "2026-03-01")).toBe("outcome_due");
    expect(arrangementState("2026-02-28", "kept", "2026-03-01")).toBe("kept");
    expect(arrangementState("2026-03-02", "canceled", "2026-03-01")).toBe("canceled");
  });
});

describe("who can use the tabs", () => {
  it("lets whoever works the client record, each tab by its own permission", async () => {
    const p = await client();
    expect((await addAppointment(p)).status).toBe(201);
    expect((await addRide(p)).status).toBe(201);
    expect((await addHelp(p)).status).toBe(201);
    // An intern on the case: appointments and rides, not money.
    const theirs = await client(internId);
    expect((await addAppointment(theirs, {}, intern)).status).toBe(201);
    expect((await addRide(theirs, {}, intern)).status).toBe(201);
    expect((await addHelp(theirs, {}, intern)).status).toBe(403);
    // Billing: the money only.
    expect((await addHelp(p, {}, billing)).status).toBe(201);
    expect((await addAppointment(p, {}, billing)).status).toBe(403);
    expect((await addRide(p, {}, billing)).status).toBe(403);
  });

  it("shows them to anyone who can see the client, and to nobody else", async () => {
    const p = await client();
    await addAppointment(p);
    await addRide(p);
    await addHelp(p);
    expect(await listAppointments(p, qa)).toHaveLength(1);
    expect((await listRides(p, qa)).rides).toHaveLength(1);
    expect((await listHelp(p, qa)).entries).toHaveLength(1);
    expect((await addAppointment(p, {}, qa)).status).toBe(403);
    for (const tab of ["appointments", "rides", "financial-assistance"]) {
      expect((await otherChw.get(`/api/participants/${p.participantId}/${tab}`)).status).toBe(404);
    }
    expect((await addAppointment(p, {}, otherChw)).status).toBe(404);
  });

  it("takes nothing new on a closed stay, and leaves the former case manager reading only", async () => {
    const p = await client();
    const id = (await addHelp(p)).body.id;
    expect((await director.post(`/api/episodes/${p.episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    for (const res of [await addAppointment(p, {}, director), await addRide(p, {}, director), await addHelp(p, {}, director)]) {
      expect(res.status).toBe(409);
    }
    expect((await listHelp(p)).entries).toHaveLength(1);
    expect((await chw.patch(`/api/financial-assistance/${id}`, { note: "x" })).status).toBe(404);
  });
});

describe("appointments", () => {
  it("are kept with their time and place, and say who recorded them", async () => {
    const p = await client();
    await addAppointment(p, { appointmentDate: isoDaysAgo(-5), location: "  ", startTime: "" });
    await addAppointment(p);
    const [ahead, behind] = await listAppointments(p);
    expect(ahead).toMatchObject({ state: "upcoming", location: null, startTime: null });
    expect(behind).toMatchObject({ kind: "medical", startTime: "14:30", withWhom: "Sample Clinic", state: "outcome_due" });
    expect(behind.recordedByName).toBeTruthy();
    expect((await addAppointment(p, { startTime: "25:00" })).status).toBe(400);
    expect((await addAppointment(p, { withWhom: " " })).status).toBe(400);
  });

  it("can be called off ahead of the day, but not kept or missed before it", async () => {
    const p = await client();
    expect((await addAppointment(p, { appointmentDate: isoDaysAgo(-2), outcome: "kept" })).status).toBe(422);
    const id = (await addAppointment(p, { appointmentDate: isoDaysAgo(-2) })).body.id;
    expect((await chw.post(`/api/appointments/${id}/outcome`, { outcome: "missed" })).status).toBe(422);
    expect((await chw.post(`/api/appointments/${id}/outcome`, { outcome: "canceled" })).status).toBe(200);
    // Nor moved ahead of today once it was kept.
    const kept = (await addAppointment(p, { outcome: "kept" })).body.id;
    expect((await chw.patch(`/api/appointments/${kept}`, { appointmentDate: isoDaysAgo(-1) })).status).toBe(422);
  });

  it("records an outcome with who said so, and takes back one recorded by mistake", async () => {
    const p = await client();
    const id = (await addAppointment(p)).body.id;
    await chw.post(`/api/appointments/${id}/outcome`, { outcome: "missed" });
    expect((await listAppointments(p))[0]).toMatchObject({ state: "missed", outcome: "missed" });
    expect((await listAppointments(p))[0].outcomeByName).toBeTruthy();
    await chw.post(`/api/appointments/${id}/outcome`, { outcome: null });
    expect((await listAppointments(p))[0]).toMatchObject({ state: "outcome_due", outcomeByName: null, outcomeAt: null });
  });

  it("puts old and new dates in the trail, but only names what was typed", async () => {
    const p = await client();
    const id = (await addAppointment(p)).body.id;
    await chw.patch(`/api/appointments/${id}`, { appointmentDate: isoDaysAgo(1), withWhom: "Private Specialist", kind: "medical" });
    const line = await lastAudit(p.participantId, "appointment.changed");
    expect(line!.detail).toBe(`date ${isoDaysAgo(3)} to ${isoDaysAgo(1)}, who with`);
    // Saving the form unchanged writes nothing.
    const before = (await db.select().from(auditLog).where(eq(auditLog.entityId, p.participantId))).length;
    expect((await chw.patch(`/api/appointments/${id}`, { appointmentDate: isoDaysAgo(1), withWhom: "Private Specialist" })).status).toBe(200);
    expect((await db.select().from(auditLog).where(eq(auditLog.entityId, p.participantId))).length).toBe(before);
  });
});

describe("transportation", () => {
  it("adds up only rides that are over, in cents that come out right", async () => {
    const p = await client();
    await addRide(p, { price: "10.10", outcome: "completed" });
    await addRide(p, { price: "20.20", outcome: "no_show" });
    await addRide(p, { price: "99.00" });
    const voided = (await addRide(p, { price: "50", outcome: "completed" })).body.id;
    await chw.post(`/api/rides/${voided}/void`, { reason: "Entered twice" });
    const { spent, rides: rows } = await listRides(p);
    expect(spent).toBe("30.30");
    expect(rows).toHaveLength(4);
    expect(rows.find((r: { id: string }) => r.id === voided)).toMatchObject({ state: "void", voidReason: "Entered twice" });
  });

  it("puts the price right with the outcome, or leaves it alone when none is sent", async () => {
    const p = await client();
    const id = (await addRide(p)).body.id;
    await chw.post(`/api/rides/${id}/outcome`, { outcome: "completed" });
    expect((await listRides(p)).rides[0].price).toBe("18.50");
    await chw.post(`/api/rides/${id}/outcome`, { outcome: "completed", price: "21.75" });
    expect((await lastAudit(p.participantId, "ride.outcome"))!.detail).toContain("price 18.50 to 21.75");
    await chw.post(`/api/rides/${id}/outcome`, { outcome: "canceled", price: "" });
    expect((await listRides(p)).rides[0]).toMatchObject({ state: "canceled", price: null });
    expect((await addRide(p, { rideDate: isoDaysAgo(-1), outcome: "completed" })).status).toBe(422);
    expect((await addRide(p, { price: "-5" })).status).toBe(400);
    expect((await addRide(p, { price: "12.345" })).status).toBe(400);
  });

  it("is for one of this client's own appointments, never another's or a voided one", async () => {
    const p = await client();
    const other = await client();
    const theirs = (await addAppointment(other)).body.id;
    const mine = (await addAppointment(p)).body.id;
    const refused = await addRide(p, { appointmentId: theirs });
    expect(refused.status).toBe(422);
    const id = (await addRide(p, { appointmentId: mine })).body.id;
    expect((await listRides(p)).rides[0].appointment).toEqual({ kind: "medical", withWhom: "Sample Clinic" });
    expect((await chw.patch(`/api/rides/${id}`, { appointmentId: theirs })).status).toBe(422);
    await chw.post(`/api/appointments/${mine}/void`, { reason: "Wrong client" });
    // The ride stays, no longer naming it, and can still be edited.
    expect((await listRides(p)).rides[0].appointment).toBeNull();
    expect((await chw.patch(`/api/rides/${id}`, { appointmentId: mine, note: "Drop at the side door" })).status).toBe(200);
    expect((await addRide(p, { appointmentId: mine })).status).toBe(422);
  });

  it("keeps addresses out of the audit log", async () => {
    const p = await client();
    const id = (await addRide(p)).body.id;
    await chw.patch(`/api/rides/${id}`, { toAddress: "77 Shelter Court" });
    const lines = await db.select().from(auditLog).where(eq(auditLog.entityId, p.participantId));
    expect(lines.some((l) => /Home Ave|Example St|Shelter Court/.test(l.detail ?? ""))).toBe(false);
    expect((await lastAudit(p.participantId, "ride.changed"))!.detail).toBe("destination");
  });
});

describe("financial assistance", () => {
  it("totals what was given without floats, voided entries left out", async () => {
    const p = await client();
    await addHelp(p, { amount: "0.10" });
    await addHelp(p, { amount: "0.20" });
    const id = (await addHelp(p, { amount: "500" })).body.id;
    expect((await listHelp(p)).total).toBe("500.30");
    await chw.post(`/api/financial-assistance/${id}/void`, { reason: "Check was never cashed" });
    const after = await listHelp(p);
    expect(after).toMatchObject({ total: "0.30", totalThisStay: "0.30", housingDepositsPaid: "0.00" });
    expect(after.entries).toHaveLength(3);
    expect((await chw.post(`/api/financial-assistance/${id}/void`, { reason: "again" })).status).toBe(409);
    expect((await chw.patch(`/api/financial-assistance/${id}`, { amount: "1" })).status).toBe(409);
  });

  it("splits out this stay after a readmission", async () => {
    const p = await client();
    await addHelp(p, { amount: "40" });
    await director.post(`/api/episodes/${p.episodeId}/close`, { closureReason: "completed" });
    const readmitted = await director.post("/api/episodes", { participantId: p.participantId, startDate: isoDaysAgo(0), assignedWorkerId: chwId });
    expect(readmitted.status, JSON.stringify(readmitted.body)).toBe(201);
    await addHelp(p, { amount: "5", givenDate: isoDaysAgo(0) });
    expect(await listHelp(p)).toMatchObject({ total: "45.00", totalThisStay: "5.00" });
  });

  it("logs only money already given, and more than nothing", async () => {
    const p = await client();
    expect((await addHelp(p, { givenDate: isoDaysAgo(-1) })).status).toBe(422);
    expect((await addHelp(p, { amount: "0" })).status).toBe(400);
    expect((await addHelp(p, { amount: 12.5 })).status).toBe(400);
    const id = (await addHelp(p)).body.id;
    expect((await chw.patch(`/api/financial-assistance/${id}`, { givenDate: isoDaysAgo(-1) })).status).toBe(422);
  });

  it("keeps the old amount in the trail when one is corrected", async () => {
    const p = await client();
    const id = (await addHelp(p)).body.id;
    await chw.patch(`/api/financial-assistance/${id}`, { amount: "102.10", paidTo: "Someone Else" });
    expect((await lastAudit(p.participantId, "financial_assistance.changed"))!.detail).toBe("amount 120.10 to 102.10, paid to");
    // 102.1 is the same money, not a change.
    await chw.patch(`/api/financial-assistance/${id}`, { amount: "102.1" });
    expect((await listHelp(p)).entries[0].amount).toBe("102.10");
    expect((await lastAudit(p.participantId, "financial_assistance.changed"))!.detail).toBe("amount 120.10 to 102.10, paid to");
  });

  it("takes a receipt from this client's own uploaded documents only", async () => {
    const p = await client();
    const other = await client();
    const doc = async (participantId: string, status: "uploaded" | "pending" | "voided") =>
      (
        await db
          .insert(documents)
          .values({
            participantId,
            description: "Receipt",
            storageKey: unique("k"),
            originalFilename: "r.pdf",
            contentType: "application/pdf",
            sizeBytes: 1,
            uploadedById: chwId,
            status,
            ...(status === "pending" ? {} : { uploadedAt: new Date() }),
            ...(status === "voided" ? { voidedAt: new Date(), voidedById: chwId, voidReason: "x" } : {}),
          })
          .returning()
      )[0]!.id;
    expect((await addHelp(p, { documentId: await doc(other.participantId, "uploaded") })).status).toBe(422);
    expect((await addHelp(p, { documentId: await doc(p.participantId, "pending") })).status).toBe(422);
    expect((await addHelp(p, { documentId: await doc(p.participantId, "voided") })).status).toBe(422);
    const mine = await doc(p.participantId, "uploaded");
    expect((await addHelp(p, { documentId: mine })).status).toBe(201);
    expect((await listHelp(p)).entries[0].receipt).toEqual({ id: mine, description: "Receipt", voided: false });
    expect((await chw.post(`/api/documents/${mine}/void`, { reason: "Blurry" })).status).toBe(200);
    expect((await listHelp(p)).entries[0].receipt.voided).toBe(true);
    // Its entry can still be corrected.
    expect((await chw.patch(`/api/financial-assistance/${(await listHelp(p)).entries[0].id}`, { documentId: mine, note: "x" })).status).toBe(200);
  });
});

describe("the database's own checks", () => {
  it("refuse a half-recorded outcome or void, a bad time, and money that isn't", async () => {
    const p = await client();
    const base = { participantId: p.participantId, episodeId: p.episodeId, recordedById: chwId };
    const a = { ...base, kind: "medical" as const, appointmentDate: isoDaysAgo(1), withWhom: "x" };
    await expect(db.insert(appointments).values({ ...a, outcome: "kept" })).rejects.toThrow();
    await expect(db.insert(appointments).values({ ...a, voidedAt: new Date() })).rejects.toThrow();
    await expect(db.insert(appointments).values({ ...a, startTime: "9am" })).rejects.toThrow();
    const r = { ...base, kind: "taxi" as const, rideDate: isoDaysAgo(1), fromAddress: "x", toAddress: "y" };
    await expect(db.insert(rides).values({ ...r, price: "-1" })).rejects.toThrow();
    await expect(db.insert(rides).values({ ...r, outcome: "completed" })).rejects.toThrow();
    const f = { ...base, kind: "food" as const, givenDate: isoDaysAgo(1), paidTo: "x", method: "cash" as const };
    await expect(db.insert(financialAssistance).values({ ...f, amount: "0" })).rejects.toThrow();
    await expect(db.insert(financialAssistance).values({ ...f, amount: "5", voidReason: "x" })).rejects.toThrow();
  });
});

describe("elsewhere", () => {
  it("is in the whole-record export, voided rows too", async () => {
    const p = await client();
    await addAppointment(p);
    await addRide(p);
    const id = (await addHelp(p)).body.id;
    await chw.post(`/api/financial-assistance/${id}/void`, { reason: "Duplicate" });
    const doc = (await director.post(`/api/participants/${p.participantId}/record-export`, { purpose: "participant_request" })).body;
    expect(doc.appointments).toHaveLength(1);
    expect(doc.transportation.rides).toHaveLength(1);
    expect(doc.financialAssistance.entries[0].voidReason).toBe("Duplicate");
  });

  it("can be reported on: outcomes derived, voided left out, addresses and payees only with names", async () => {
    const worker = await staff(db, "clinical_director");
    const p = await client(worker.id);
    await addAppointment(p, { outcome: "missed" }, director);
    await addAppointment(p, { appointmentDate: isoDaysAgo(-4) }, director);
    await addAppointment(p, {}, director);
    const gone = (await addAppointment(p, {}, director)).body.id;
    await director.post(`/api/appointments/${gone}/void`, { reason: "x" });
    const clientId = (await director.get(`/api/participants/${p.participantId}`)).body.clientId;
    const run = (subject: string, columns: string[]) =>
      director.post("/api/reports/run", { subject, columns, groupBy: [], filters: [{ column: "client_id", op: "eq", value: clientId }], identified: false });
    expect((await run("appointments", ["state"])).body.rows.map((r: { state: string }) => r.state).sort()).toEqual(["Coming up", "Missed", "Not recorded"]);
    await addRide(p, {}, director);
    expect((await run("rides", ["kind", "price"])).body.rows).toEqual([{ kind: "Shared ride (Uber, Lyft)", price: "18.50" }]);
    expect((await run("rides", ["to_address"])).status).toBe(400);
    await addHelp(p, {}, director);
    expect((await run("financial_assistance", ["amount", "has_receipt"])).body.rows).toEqual([{ amount: "120.10", has_receipt: false }]);
    expect((await run("financial_assistance", ["paid_to"])).status).toBe(400);
  });
});

describe("the same thing week after week", () => {
  const weekly = (times: number) => ({ repeat: { everyWeeks: 1, times } });

  it("works out its days, the first included, across a daylight saving change", () => {
    expect(repeatDays("2026-10-21", { everyWeeks: 1, times: 4 })).toEqual(["2026-10-21", "2026-10-28", "2026-11-04", "2026-11-11"]);
    expect(repeatDays("2026-12-24", { everyWeeks: 2, times: 2 })).toEqual(["2026-12-24", "2027-01-07"]);
    expect(repeatDays("2026-12-24", null)).toEqual(["2026-12-24"]);
    expect(nextFreeWeek("2026-12-01", ["2026-12-01", "2026-12-08", "2026-12-22"], "2026-12-02")).toBe("2026-12-15");
    // Repeating an old one starts from now, on its day of the week.
    expect(nextFreeWeek("2026-10-06", [], "2026-12-01")).toBe("2026-12-01");
    expect(nextFreeWeek("2026-10-06", ["2026-12-08"], "2026-12-02")).toBe("2026-12-15");
  });

  it("finds that week's turn of an appointment: same type, same people, the same time when there are two", () => {
    const base = { kind: "medical" as const, withWhom: "Sample Clinic", startTime: "14:30", appointmentDate: "2026-12-08", outcome: null, voidedAt: null };
    const at = (extra: object) => ({ ...base, ...extra });
    expect(sameAppointmentOn([at({ appointmentDate: "2026-12-09" }), at({ kind: "legal" }), at({ withWhom: "Another" })], base, "2026-12-08")).toBeNull();
    expect(sameAppointmentOn([at({ voidedAt: new Date() }), at({ outcome: "canceled" })], base, "2026-12-08")).toBeNull();
    expect(sameAppointmentOn([at({ startTime: "09:00" }), at({ withWhom: " sample clinic " })], base, "2026-12-08")?.withWhom).toBe(" sample clinic ");
    expect(sameAppointmentOn([at({ startTime: "09:00" })], base, "2026-12-08")?.startTime).toBe("09:00");
  });

  it("adds an appointment for each week, each on its own from then on, with one line in the trail", async () => {
    const p = await client();
    const first = isoDaysAgo(3);
    const res = await addAppointment(p, { outcome: "kept", ...weekly(4) });
    expect(res.status).toBe(201);
    const list = (await listAppointments(p)).reverse();
    expect(list.map((a: any) => a.appointmentDate)).toEqual([0, 7, 14, 21].map((d) => addDays(first, d)));
    // What happened at the first one says nothing about the ones to come.
    expect(list.map((a: any) => a.state)).toEqual(["kept", "upcoming", "upcoming", "upcoming"]);
    expect(list.every((a: any) => a.withWhom === "Sample Clinic" && a.startTime === "14:30" && a.episodeId === p.episodeId)).toBe(true);
    expect(res.body.id).toBe(list[0].id);
    const lines = await db.select().from(auditLog).where(and(eq(auditLog.entityId, p.participantId), eq(auditLog.action, "appointment.recorded")));
    expect(lines.map((l) => l.detail)).toEqual([`Medical, ${first}, kept, then every week to ${addDays(first, 21)}, 4 in all`]);
    expect((await chw.post(`/api/appointments/${list[2].id}/outcome`, { outcome: "canceled" })).status).toBe(200);
    expect((await listAppointments(p)).map((a: any) => a.state)).toEqual(["upcoming", "canceled", "upcoming", "kept"]);
  });

  it("adds a ride for each week to that week's appointment, the confirmation number on the first alone", async () => {
    const p = await client();
    const day = isoDaysAgo(-2);
    await addAppointment(p, { appointmentDate: day, ...weekly(3) });
    const [third, second, first] = await listAppointments(p);
    await chw.post(`/api/appointments/${second.id}/void`, { reason: "Clinic closed" });
    // Collected the day before, so a day counts from the appointment's own.
    const res = await addRide(p, { rideDate: addDays(day, -1), appointmentId: first.id, driverOrConfirmation: "ABC123", ...weekly(3) });
    expect(res.status).toBe(201);
    const list = (await listRides(p)).rides.reverse();
    expect(list.map((r: any) => r.rideDate)).toEqual([-1, 6, 13].map((d) => addDays(day, d)));
    expect(list.map((r: any) => r.appointmentId)).toEqual([first.id, null, third.id]);
    expect(list.map((r: any) => r.driverOrConfirmation)).toEqual(["ABC123", null, null]);
    expect(list.map((r: any) => r.price)).toEqual(["18.50", "18.50", "18.50"]);
    expect((await lastAudit(p.participantId, "ride.recorded"))?.detail).toContain("$18.50 each, then every week to");
  });

  it("refuses a run too long, too short or at another pace, and never adds part of one", async () => {
    const p = await client();
    for (const repeat of [{ everyWeeks: 1, times: REPEAT_MOST + 1 }, { everyWeeks: 1, times: 1 }, { everyWeeks: 3, times: 4 }, { everyWeeks: 1, times: 2.5 }]) {
      expect((await addAppointment(p, { repeat })).status).toBe(400);
      expect((await addRide(p, { repeat })).status).toBe(400);
    }
    expect((await addAppointment(p, { appointmentDate: isoDaysAgo(-2), outcome: "kept", ...weekly(3) })).status).toBe(422);
    expect((await addAppointment(p, weekly(3), otherChw)).status).toBe(404);
    expect(await listAppointments(p)).toHaveLength(0);
    expect((await listRides(p)).rides).toHaveLength(0);
  });
});
