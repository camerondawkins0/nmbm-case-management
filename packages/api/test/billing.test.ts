import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { auditLog, ecmEncounters, ecmHcpcsCodes, notes, participants, type Db } from "@nmbm/db";
import { and, eq, sql } from "drizzle-orm";
import { addDays, chargeFor, sumMoney } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique, isoDaysAgo } from "./support/fixtures.js";
import { INVOICE_COLUMNS } from "../src/modules/billing/service.js";

// Health plan billing (CalAIM ECM), from the WSL system: contracts and
// NMBM's billing details, enrollment, the billing on a contact note with
// its code worked out on the server, and invoices in DHCS's layout. Over
// HTTP as several people, since who may do what is most of it.

let app: FastifyInstance;
let db: Db;
let director: Client; // clinical staff; enrolls, records, voids
let directorId: string;
let billing: Client; // invoices and sets up
let manager: Client; // approves CHW notes
let chw: Client; // non-clinical; records on their own caseload
let chwId: string;
let otherChw: Client;
let contractId: string;
let unratedContractId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  billing = await signIn(app, (await staff(db, "billing_coordinator")).email);
  manager = await signIn(app, (await staff(db, "program_manager")).email);
  const c = await staff(db, "community_health_worker");
  chwId = c.id;
  chw = await signIn(app, c.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);

  const contract = await billing.post("/api/billing/contracts", {
    name: unique("Kaiser ECM "),
    payer: "kaiser",
    invoicePayerName: "Full Circle Health Network",
    invoicePayerId: "FCHN01",
    unitRate: "127.50",
  });
  expect(contract.status, JSON.stringify(contract.body)).toBe(201);
  contractId = contract.body.id;
  unratedContractId = (
    await billing.post("/api/billing/contracts", { name: unique("Molina ECM "), payer: "molina", invoicePayerName: "Molina" })
  ).body.id;
});
afterAll(async () => app?.close());

type Client_ = { participantId: string; episodeId: string; templateId: string };

// A client on the CHW's caseload, enrolled under the contract from 60 days ago.
async function enrolledClient(contract = contractId, from = isoDaysAgo(60)): Promise<Client_> {
  const p = await admit(db, { workerId: chwId, actorId: directorId, startDate: isoDaysAgo(90) });
  const res = await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId: contract, enrollmentDate: from });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return p;
}

async function note(p: Client_, as: Client = chw, extra: Record<string, unknown> = {}) {
  const res = await as.post("/api/notes", {
    participantId: p.participantId,
    episodeId: p.episodeId,
    templateId: p.templateId,
    contactResult: "contacted",
    body: "Met at home, went over the care plan.",
    serviceDate: isoDaysAgo(5),
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.note.id as string;
}

const bill = (noteId: string, extra: Record<string, unknown> = {}, as: Client = chw) =>
  as.post(`/api/notes/${noteId}/billing`, { eventType: "core_service", modality: "in_person", placeOfService: "12", ...extra });

async function approve(noteId: string) {
  const res = await manager.post(`/api/notes/${noteId}/approve`, {});
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

describe("an invoice can't be raised before NMBM's billing details exist", () => {
  it("refuses, saying what's missing", async () => {
    const p = await enrolledClient();
    const n = await note(p);
    expect((await bill(n)).status).toBe(201);
    await approve(n);
    const res = await billing.post("/api/billing/invoices", { contractId, periodStart: isoDaysAgo(30), periodEnd: isoDaysAgo(0) });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/billing details/);
  });
});

describe("setting billing up", () => {
  it("is for whoever holds billing.configure, and NMBM's details are one record", async () => {
    const profile = {
      legalName: "Next Move Best Move",
      npi: "1234567893",
      tin: "12-3456789",
      phone: "(310) 555-0100",
      address: "1 Main St",
      city: "Gardena",
      state: "ca",
      zip: "90247",
    };
    expect((await chw.put("/api/billing/profile", profile)).status).toBe(403);
    expect((await director.put("/api/billing/profile", profile)).status).toBe(403);
    expect((await billing.put("/api/billing/profile", { ...profile, npi: "123" })).status).toBe(400);
    const first = await billing.put("/api/billing/profile", profile);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body).toMatchObject({ state: "CA", tin: "123456789" });
    const second = await billing.put("/api/billing/profile", { ...profile, city: "Long Beach" });
    expect(second.body.id).toBe(first.body.id);
    expect((await db.execute(sql`select count(*)::int as n from billing_profile`))[0]).toEqual({ n: 1 });
    // The database holds it to one row too.
    await expect(db.execute(sql`insert into billing_profile (legal_name, npi, tin, phone, address, city, state, zip, updated_by_id)
      select legal_name, npi, tin, phone, address, city, state, zip, updated_by_id from billing_profile`)).rejects.toThrow();
  });

  it("keeps contracts, retired never deleted, and shows them to whoever enrolls or invoices", async () => {
    expect((await chw.post("/api/billing/contracts", { name: "X", payer: "kaiser", invoicePayerName: "X" })).status).toBe(403);
    expect((await billing.post("/api/billing/contracts", { name: "X", payer: "kaiser", invoicePayerName: "X", unitRate: "12.345" })).status).toBe(400);
    const made = (await billing.post("/api/billing/contracts", { name: unique("Retire me "), payer: "blue_shield", invoicePayerName: "FCHN" })).body;
    expect((await billing.patch(`/api/billing/contracts/${made.id}`, { active: false })).body.active).toBe(false);
    const seen = (await director.get("/api/billing/contracts")).body as { id: string; active: boolean }[];
    expect(seen.find((c) => c.id === made.id)?.active).toBe(false);
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    const res = await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId: made.id, enrollmentDate: isoDaysAgo(1) });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/retired/);
  });

  it("keeps staff NPIs, ten digits, and shows the DHCS code table read-only", async () => {
    const setup = (await billing.get("/api/billing/setup")).body;
    const ecm = setup.codes.filter((c: { program: string }) => c.program === "ecm");
    expect(ecm).toHaveLength(9);
    expect(ecm.map((c: { hcpcsCode: string }) => c.hcpcsCode).sort()[0]).toBe("G9007");
    expect((await billing.put(`/api/billing/staff/${chwId}/npi`, { npi: "12" })).status).toBe(400);
    expect((await billing.put(`/api/billing/staff/${chwId}/npi`, { npi: "1987654321" })).status).toBe(200);
    expect((await chw.put(`/api/billing/staff/${chwId}/npi`, { npi: "1987654321" })).status).toBe(403);
    expect((await chw.get("/api/billing/setup")).status).toBe(403);
  });
});

describe("enrollment", () => {
  it("is recorded by whoever holds billing.enroll, on a client they can change, and read by billing.view", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    const body = { contractId, enrollmentDate: isoDaysAgo(10), populationOfFocus: "Adults experiencing homelessness" };
    expect((await chw.post(`/api/participants/${p.participantId}/ecm-enrollments`, body)).status).toBe(403);
    expect((await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, body)).status).toBe(201);
    const seen = (await chw.get(`/api/participants/${p.participantId}/billing`)).body;
    expect(seen.enrollments).toHaveLength(1);
    expect(seen.enrollments[0]).toMatchObject({ contractId, enrollmentDate: isoDaysAgo(10), disenrollmentDate: null });
    // Somebody else's client answers as a missing one.
    expect((await otherChw.get(`/api/participants/${p.participantId}/billing`)).status).toBe(404);
    // Seeing billing needs its permission, not only the record.
    const noBilling = await signIn(app, (await staffWith(db, ["participants.read.all"])).email);
    expect((await noBilling.get(`/api/participants/${p.participantId}/billing`)).status).toBe(403);
  });

  it("never overlaps another, under any contract, even two at once", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    const tries = await Promise.all([
      director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId, enrollmentDate: isoDaysAgo(30) }),
      director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId: unratedContractId, enrollmentDate: isoDaysAgo(20) }),
    ]);
    expect(tries.map((r) => r.status).sort()).toEqual([201, 409]);
    const open = tries.find((r) => r.status === 201)!.body;
    // An earlier start would run into it too.
    expect((await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId, enrollmentDate: isoDaysAgo(100) })).status).toBe(409);
    // After it ends, a new one can start the day after.
    const ended = await director.post(`/api/ecm-enrollments/${open.id}/disenroll`, { disenrollmentDate: isoDaysAgo(5), disenrollmentReason: "Plan changed" });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    const sameDay = await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId, enrollmentDate: isoDaysAgo(5) });
    expect(sameDay.status).toBe(409);
    expect(sameDay.body.message).toContain(`through ${isoDaysAgo(5)}`);
    expect(sameDay.body.message).toContain(`Start this one on ${isoDaysAgo(4)} or later`);
    expect((await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId, enrollmentDate: isoDaysAgo(4) })).status).toBe(201);
  });

  // Reported from use: end an enrollment today, then enroll again with the
  // form's dates left at today. The ended one still covers today, so the
  // refusal has to say that and name tomorrow, not call them still enrolled.
  it("after ending one today, refuses today by naming tomorrow, and takes tomorrow", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId });
    const today = isoDaysAgo(0);
    const tomorrow = addDays(today, 1);
    const first = await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId, enrollmentDate: isoDaysAgo(40) });
    expect(first.status).toBe(201);
    const whileOpen = await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId: unratedContractId, enrollmentDate: today });
    expect(whileOpen.status).toBe(409);
    expect(whileOpen.body.message).toMatch(/still enrolled under .* with no end date/);
    const ended = await director.post(`/api/ecm-enrollments/${first.body.id}/disenroll`, { disenrollmentDate: today, disenrollmentReason: "Plan changed" });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    const again = await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId: unratedContractId, enrollmentDate: today });
    expect(again.status).toBe(409);
    expect(again.body.message).not.toMatch(/still enrolled/);
    expect(again.body.message).toContain(`Start this one on ${tomorrow} or later`);
    const next = await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId: unratedContractId, enrollmentDate: tomorrow });
    expect(next.status, JSON.stringify(next.body)).toBe(201);
    const seen = (await director.get(`/api/participants/${p.participantId}/billing`)).body.enrollments;
    expect(seen).toHaveLength(2);
  });

  it("ends with a reason, once, not before it began, and not leaving billed notes after the end", async () => {
    const p = await enrolledClient(contractId, isoDaysAgo(20));
    const id = (await chw.get(`/api/participants/${p.participantId}/billing`)).body.enrollments[0].id;
    expect((await director.post(`/api/ecm-enrollments/${id}/disenroll`, { disenrollmentDate: isoDaysAgo(1) })).status).toBe(400);
    expect((await director.post(`/api/ecm-enrollments/${id}/disenroll`, { disenrollmentDate: isoDaysAgo(30), disenrollmentReason: "x" })).status).toBe(422);
    const n = await note(p, chw, { serviceDate: isoDaysAgo(3) });
    expect((await bill(n)).status).toBe(201);
    const stranded = await director.post(`/api/ecm-enrollments/${id}/disenroll`, { disenrollmentDate: isoDaysAgo(5), disenrollmentReason: "Moved" });
    expect(stranded.status).toBe(422);
    expect(stranded.body.message).toMatch(/1 billed note is dated after/);
    expect((await director.post(`/api/ecm-enrollments/${id}/disenroll`, { disenrollmentDate: isoDaysAgo(3), disenrollmentReason: "Moved" })).status).toBe(200);
    expect((await director.post(`/api/ecm-enrollments/${id}/disenroll`, { disenrollmentDate: isoDaysAgo(2), disenrollmentReason: "Again" })).status).toBe(409);
    const [line] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, p.participantId), eq(auditLog.action, "billing.disenrolled")));
    expect(line!.detail).toContain("Moved");
  });
});

describe("billing a note", () => {
  it("works the code out on the server from the kind, the delivery and the note's staff type", async () => {
    const p = await enrolledClient();
    const inPerson = await bill(await note(p), { unitCount: "2" });
    expect(inPerson.status, JSON.stringify(inPerson.body)).toBe(201);
    expect(inPerson.body).toMatchObject({
      hcpcsCode: "G9012",
      modifier: "U2",
      staffType: "non_clinical",
      unitCost: "127.50",
      chargeAmount: "255.00",
      state: "awaiting_note_approval",
      outreachOutcome: null,
    });
    // A code sent by the browser is ignored, not trusted.
    const phone = await bill(await note(p), { modality: "telehealth", hcpcsCode: "G9008", modifier: "U1" });
    expect(phone.body).toMatchObject({ hcpcsCode: "G9012", modifier: "U2,GQ" });
    const outreach = await bill(await note(p), { eventType: "outreach" });
    expect(outreach.body).toMatchObject({ hcpcsCode: "G9012", modifier: "U8", outreachOutcome: "successful" });
    const conference = await bill(await note(p), { eventType: "team_conference", modality: "telehealth" });
    expect(conference.body).toMatchObject({ hcpcsCode: "G9007", modifier: null });

    // Written by clinical staff (the director holds notes.clinical_staff).
    const clinical = await bill(await note(p, director), {}, director);
    expect(clinical.body).toMatchObject({ hcpcsCode: "G9008", modifier: "U1", staffType: "clinical" });
  });

  it("bills a missed contact only as outreach that didn't reach them", async () => {
    const p = await enrolledClient();
    const missed = await note(p, chw, { contactResult: "no_contact", body: "No answer." });
    const refused = await bill(missed);
    expect(refused.status).toBe(422);
    expect(refused.body.message).toMatch(/no contact/);
    const ok = await bill(missed, { eventType: "outreach", modality: "telehealth" });
    expect(ok.body).toMatchObject({ outreachOutcome: "unsuccessful", modifier: "U8,GQ" });
  });

  it("needs an enrollment covering the note's day, and a rate or a cost", async () => {
    const before = await enrolledClient(contractId, isoDaysAgo(3));
    const early = await bill(await note(before, chw, { serviceDate: isoDaysAgo(5) }));
    expect(early.status).toBe(422);
    expect(early.body.message).toMatch(/no ECM enrollment on/);

    const unrated = await enrolledClient(unratedContractId);
    const n = await note(unrated);
    expect((await bill(n)).body.message).toMatch(/no rate set/);
    const typed = await bill(n, { unitCount: "1.5", unitCost: "10.33" });
    expect(typed.status).toBe(201);
    // 15.495 to the cent, without a float, and the database agrees.
    expect(typed.body.chargeAmount).toBe("15.50");
  });

  it("is checked: place of service, units, ICD-10 codes up to ten, each once", async () => {
    const p = await enrolledClient();
    const n = await note(p);
    expect((await bill(n, { placeOfService: "home" })).status).toBe(400);
    expect((await bill(n, { unitCount: "0" })).status).toBe(400);
    expect((await bill(n, { diagnosisCodes: ["not a code"] })).status).toBe(400);
    expect((await bill(n, { diagnosisCodes: ["Z59.0", "Z59.0"] })).status).toBe(400);
    expect((await bill(n, { diagnosisCodes: Array.from({ length: 11 }, (_, i) => `Z5${i % 10}.${i}`) })).status).toBe(400);
    const ok = await bill(n, { diagnosisCodes: ["z59.01", "F32.9"] });
    expect(ok.body.diagnosisCodes).toEqual(["Z59.01", "F32.9"]);
  });

  it("is once per note while it stands; voided, the note can be billed again", async () => {
    const p = await enrolledClient();
    const n = await note(p);
    const first = await bill(n);
    const twice = await Promise.all([bill(n), bill(n)]);
    expect(twice.map((r) => r.status)).toEqual([409, 409]);
    expect((await chw.post(`/api/ecm-encounters/${first.body.id}/void`, { reason: "Wrong kind" })).status).toBe(403);
    const voided = await director.post(`/api/ecm-encounters/${first.body.id}/void`, { reason: "Wrong kind" });
    expect(voided.body).toMatchObject({ state: "voided", voidReason: "Wrong kind" });
    expect((await director.post(`/api/ecm-encounters/${first.body.id}/void`, { reason: "Again" })).status).toBe(409);
    expect((await bill(n, { eventType: "outreach" })).status).toBe(201);
    const onNote = (await chw.get(`/api/notes/${n}/billing`)).body;
    expect(onNote.encounters.map((e: { state: string }) => e.state).sort()).toEqual(["awaiting_note_approval", "voided"]);
    expect(onNote.covering).toMatchObject({ contractId });
  });

  it("is only on notes the person can change, and needs its permission", async () => {
    const p = await enrolledClient();
    const n = await note(p);
    expect((await bill(n, {}, otherChw)).status).toBe(404);
    expect((await otherChw.get(`/api/notes/${n}/billing`)).status).toBe(404);
    const noBilling = await signIn(app, (await staffWith(db, ["participants.read.all", "billing.view"])).email);
    expect((await bill(n, {}, noBilling)).status).toBe(403);
    expect((await bill("00000000-0000-0000-0000-000000000000")).status).toBe(404);
    expect((await bill("nope")).status).toBe(404);
  });

  it("refuses a note from before notes said whether clinical staff wrote them", async () => {
    const p = await enrolledClient();
    const n = await note(p);
    await db.update(notes).set({ authorClinical: null }).where(eq(notes.id, n));
    const res = await bill(n);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/clinical staff/);
  });

  it("is corrected before it's invoiced, the code worked out again, and audited", async () => {
    const p = await enrolledClient();
    const n = await note(p);
    const made = (await bill(n)).body;
    const fixed = await chw.patch(`/api/ecm-encounters/${made.id}`, { modality: "telehealth", unitCount: "3", diagnosisCodes: [] });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(fixed.body).toMatchObject({ modifier: "U2,GQ", chargeAmount: "382.50" });
    expect((await otherChw.patch(`/api/ecm-encounters/${made.id}`, { unitCount: "1" })).status).toBe(404);
    const [line] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, n), eq(auditLog.action, "billing.encounter_corrected")));
    expect(line!.detail).toMatch(/Was G9012 U2 127.50, now G9012 U2,GQ 382.50/);
  });

  it("is held by the database: the charge to its arithmetic, and the client to the note's", async () => {
    const p = await enrolledClient();
    const made = (await bill(await note(p))).body;
    await expect(db.update(ecmEncounters).set({ chargeAmount: "1.00" }).where(eq(ecmEncounters.id, made.id))).rejects.toThrow();
    const other = await admit(db, { workerId: chwId, actorId: directorId });
    await expect(db.update(ecmEncounters).set({ participantId: other.participantId }).where(eq(ecmEncounters.id, made.id))).rejects.toThrow();
  });
});

describe("a note edited after it's billed (Cameron, 2026-12-22)", () => {
  const billingOf = async (noteId: string) => (await chw.get(`/api/notes/${noteId}/billing`)).body.encounters as Record<string, unknown>[];

  it("carries a changed outcome to outreach billing, and a changed day to any", async () => {
    const p = await enrolledClient();
    const n = await note(p);
    await bill(n, { eventType: "outreach", modality: "telehealth" });
    const res = await chw.patch(`/api/notes/${n}`, { contactResult: "no_contact", serviceDate: isoDaysAgo(8) });
    expect(res.body).toMatchObject({ billingVoided: false, contactResult: "no_contact" });
    expect(await billingOf(n)).toMatchObject([{ outreachOutcome: "unsuccessful", serviceDate: isoDaysAgo(8), voidedAt: null }]);
  });

  it("voids billing for a contact that turns out not to have happened, saying so", async () => {
    const p = await enrolledClient();
    const n = await note(p);
    await bill(n);
    const res = await chw.patch(`/api/notes/${n}`, { contactResult: "no_contact", body: "No answer." });
    expect(res.body.billingVoided).toBe(true);
    const [line] = await billingOf(n);
    expect(line).toMatchObject({ state: "voided", voidReason: expect.stringMatching(/missed contact/) });
  });

  it("holds the day and outcome an invoice was sent with, and nothing else", async () => {
    const mine = (
      await billing.post("/api/billing/contracts", { name: unique("Edits "), payer: "kaiser", invoicePayerName: "Plan", unitRate: "10.00" })
    ).body.id;
    const n = await note(await enrolledClient(mine));
    const { id } = (await bill(n)).body;
    await approve(n);
    const made = await billing.post("/api/billing/invoices", { contractId: mine, periodStart: isoDaysAgo(30), periodEnd: isoDaysAgo(0) });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    for (const change of [{ contactResult: "no_contact" }, { serviceDate: isoDaysAgo(6) }]) {
      const refused = await chw.patch(`/api/notes/${n}`, change);
      expect(refused.status).toBe(409);
      expect(refused.body.message).toContain(made.body.invoiceNumber);
    }
    // Refused whole: nothing half-changed, and still approved.
    expect((await chw.get(`/api/notes/${n}`)).body).toMatchObject({ status: "approved", contactResult: "contacted", earlierVersions: [] });
    expect((await chw.patch(`/api/notes/${n}`, { body: "Met at home; care plan reviewed." })).status).toBe(200);
    expect((await billing.post(`/api/ecm-encounters/${id}/void`, { reason: "Wrong day" })).status).toBe(200);
    expect((await chw.patch(`/api/notes/${n}`, { serviceDate: isoDaysAgo(6) })).status).toBe(200);
  });
});

describe("invoices", () => {
  // Contracts of their own, so other tests' encounters don't land on these.
  async function freshContract() {
    return (await billing.post("/api/billing/contracts", { name: unique("Plan "), payer: "la_health_net", invoicePayerName: "LA Health Net", invoicePayerId: "LAHN", unitRate: "100.00" })).body.id as string;
  }

  it("takes only approved, covered, un-invoiced, live billing in the period, numbered in order", async () => {
    const contract = await freshContract();
    const p = await enrolledClient(contract);
    const ready = await note(p, chw, { serviceDate: isoDaysAgo(10) });
    const readyBill = (await bill(ready, { unitCount: "2" })).body;
    await approve(ready);
    const pending = await note(p, chw, { serviceDate: isoDaysAgo(9) });
    await bill(pending);
    const outside = await note(p, chw, { serviceDate: isoDaysAgo(40) });
    await bill(outside);
    await approve(outside);
    const withdrawn = await note(p, chw, { serviceDate: isoDaysAgo(8) });
    const w = (await bill(withdrawn)).body;
    await approve(withdrawn);
    await director.post(`/api/ecm-encounters/${w.id}/void`, { reason: "Duplicate" });

    const period = { contractId: contract, periodStart: isoDaysAgo(30), periodEnd: isoDaysAgo(0) };
    const preview = await billing.post("/api/billing/invoices/preview", period);
    expect(preview.body).toEqual({ program: "ecm", withoutContract: 0, encounterCount: 1, totalAmount: "200.00", awaitingNoteApproval: 1 });

    const made = await billing.post("/api/billing/invoices", period);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.invoiceNumber).toMatch(/^\d{10}$/);
    expect(made.body).toMatchObject({ status: "submitted", totalAmount: "200.00", encounterCount: 1 });
    expect(made.body).not.toHaveProperty("fileCsv");
    const after = (await chw.get(`/api/participants/${p.participantId}/billing`)).body.encounters as { id: string; state: string; invoiceNumber: string | null }[];
    expect(after.find((e) => e.id === readyBill.id)).toMatchObject({ state: "invoiced", invoiceNumber: made.body.invoiceNumber });

    // Nothing left in the period, so a second is refused.
    const again = await billing.post("/api/billing/invoices", period);
    expect(again.status).toBe(422);
    expect(again.body.message).toMatch(/once its note is approved/);

    // The next invoice's number follows.
    await approve(pending);
    const next = await billing.post("/api/billing/invoices", period);
    expect(BigInt(next.body.invoiceNumber)).toBe(BigInt(made.body.invoiceNumber) + 1n);

    // Invoiced billing can't be corrected, only voided.
    expect((await chw.patch(`/api/ecm-encounters/${readyBill.id}`, { unitCount: "1" })).status).toBe(409);
  });

  it("puts each encounter on one invoice, even raised twice at once", async () => {
    const contract = await freshContract();
    const p = await enrolledClient(contract);
    for (let i = 0; i < 3; i++) {
      const n = await note(p, chw, { serviceDate: isoDaysAgo(10 + i) });
      await bill(n);
      await approve(n);
    }
    const period = { contractId: contract, periodStart: isoDaysAgo(30), periodEnd: isoDaysAgo(0) };
    const both = await Promise.all([billing.post("/api/billing/invoices", period), billing.post("/api/billing/invoices", period)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(both.find((r) => r.status === 201)!.body.encounterCount).toBe(3);
  });

  it("only a contract's own clients, and only the period's days", async () => {
    const mine = await freshContract();
    const theirs = await freshContract();
    const a = await enrolledClient(mine);
    const b = await enrolledClient(theirs);
    for (const p of [a, b]) {
      const n = await note(p);
      await bill(n);
      await approve(n);
    }
    const res = await billing.post("/api/billing/invoices", { contractId: mine, periodStart: isoDaysAgo(30), periodEnd: isoDaysAgo(0) });
    expect(res.body.encounterCount).toBe(1);
    expect((await billing.post("/api/billing/invoices", { contractId: mine, periodStart: isoDaysAgo(3), periodEnd: isoDaysAgo(0) })).status).toBe(422);
  });

  it("writes DHCS's layout, safe in a spreadsheet, kept as sent, and every download is logged", async () => {
    const contract = await freshContract();
    const p = await enrolledClient(contract);
    await billing.put(`/api/billing/staff/${chwId}/npi`, { npi: "1987654321" });
    await director.patch(`/api/participants/${p.participantId}/details`, { mediCalCin: "92345678A", addressLine1: "5 Elm St", city: "Gardena", postalCode: "90247" });
    await db.update(participants).set({ firstName: "=HYPERLINK(\"x\")" }).where(eq(participants.id, p.participantId));
    const housed = await note(p, chw, { serviceDate: isoDaysAgo(12) });
    await bill(housed, { diagnosisCodes: ["Z59.0", "F32.9"] });
    await approve(housed);
    const unhoused = await note(p, chw, { serviceDate: isoDaysAgo(11) });
    await bill(unhoused, { homelessnessIndicator: true, placeOfService: "04" });
    await approve(unhoused);
    const invoice = (await billing.post("/api/billing/invoices", { contractId: contract, periodStart: isoDaysAgo(30), periodEnd: isoDaysAgo(0), invoiceDate: isoDaysAgo(0) })).body;

    const res = await app.inject({ method: "POST", url: `/api/billing/invoices/${invoice.id}/file`, headers: { cookie: billing.cookie! } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    const [header, first, second] = res.body.split("\r\n");
    expect(header).toBe(INVOICE_COLUMNS.join(","));
    expect(INVOICE_COLUMNS.slice(0, 3)).toEqual(["Billing NPI", "Billing TIN", "Billing name"]);
    expect(INVOICE_COLUMNS.at(-1)).toBe("Invoice number");
    const [{ clientId }] = await db.select({ clientId: participants.clientId }).from(participants).where(eq(participants.id, p.participantId));
    expect(first).toContain(`1987654321,`);
    expect(first).toContain(`,92345678A,${clientId},`);
    expect(first).toContain(`"'=HYPERLINK(""x"")"`);
    expect(first).toContain(",N,5 Elm St,Gardena,90247,1980-01-01,LAHN,LA Health Net,G9012,U2,");
    expect(first).toContain(",Z59.0;F32.9,100.00,100.00,");
    expect(first!.endsWith(`,${invoice.invoiceNumber}`)).toBe(true);
    expect(second).toContain(",Y,HOMELESS,HOMELESS,HOMELESS,");
    expect(second).toContain(",04,");

    // Changing the record afterwards doesn't change what was sent.
    await director.patch(`/api/participants/${p.participantId}/details`, { mediCalCin: "93456789B" });
    const later = await app.inject({ method: "POST", url: `/api/billing/invoices/${invoice.id}/file`, headers: { cookie: billing.cookie! } });
    expect(later.body).toBe(res.body);

    const lines = await db.select().from(auditLog).where(and(eq(auditLog.entityId, invoice.id), eq(auditLog.action, "billing.invoice_downloaded")));
    expect(lines).toHaveLength(2);
    expect(JSON.stringify(lines)).not.toContain("92345678A");
  });

  it("is tracked with the plan; voiding one frees its billing for the next, and is final", async () => {
    const contract = await freshContract();
    const p = await enrolledClient(contract);
    const n = await note(p);
    const e = (await bill(n)).body;
    await approve(n);
    const period = { contractId: contract, periodStart: isoDaysAgo(30), periodEnd: isoDaysAgo(0) };
    const invoice = (await billing.post("/api/billing/invoices", period)).body;
    expect((await billing.patch(`/api/billing/invoices/${invoice.id}`, { status: "rejected" })).body.status).toBe("rejected");
    expect((await billing.patch(`/api/billing/invoices/${invoice.id}`, { status: "voided" })).body.status).toBe("voided");
    expect((await billing.patch(`/api/billing/invoices/${invoice.id}`, { status: "paid" })).status).toBe(409);
    const freed = (await chw.get(`/api/participants/${p.participantId}/billing`)).body.encounters.find((x: { id: string }) => x.id === e.id);
    expect(freed).toMatchObject({ state: "ready", invoiceId: null });
    const reissued = await billing.post("/api/billing/invoices", period);
    expect(reissued.status).toBe(201);
    expect(reissued.body.invoiceNumber).not.toBe(invoice.invoiceNumber);
    // The voided one still has the file it was.
    const file = await app.inject({ method: "POST", url: `/api/billing/invoices/${invoice.id}/file`, headers: { cookie: billing.cookie! } });
    expect(file.body.split("\r\n")).toHaveLength(2);
    const list = (await billing.get("/api/billing/invoices")).body as { id: string; status: string }[];
    expect(list.find((i) => i.id === invoice.id)?.status).toBe("voided");
  });

  it("are for billing.invoice holders who see every client", async () => {
    const period = { contractId, periodStart: isoDaysAgo(30), periodEnd: isoDaysAgo(0) };
    expect((await chw.get("/api/billing/invoices")).status).toBe(403);
    expect((await director.post("/api/billing/invoices", period)).status).toBe(403);
    const caseloadOnly = await signIn(app, (await staffWith(db, ["participants.read.own", "billing.invoice"])).email);
    const res = await caseloadOnly.post("/api/billing/invoices", period);
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/every client/);
    expect((await caseloadOnly.post("/api/billing/invoices/preview", period)).status).toBe(403);
  });
});

describe("money without floats", () => {
  it("multiplies and adds dollars and cents exactly", () => {
    expect(chargeFor("1", "450.10")).toBe("450.10");
    expect(chargeFor("3", "0.10")).toBe("0.30");
    expect(chargeFor("1.5", "10.33")).toBe("15.50");
    expect(chargeFor("0.25", "0.01")).toBe("0.00");
    expect(chargeFor("2", "127.5")).toBe("255.00");
    expect(sumMoney(["0.10", "0.20", "450.1"])).toBe("450.40");
    expect(sumMoney([])).toBe("0.00");
  });
});

describe("in reports", () => {
  it("ECM billing and enrollments are subjects behind billing.view, scoped to the caseload", async () => {
    const p = await enrolledClient();
    const n = await note(p);
    await bill(n);
    const reporter = await signIn(app, (await staffWith(db, ["participants.read.all", "reports.run"])).email);
    const subjects = (await reporter.get("/api/reports/subjects")).body.subjects.map((s: { key: string }) => s.key);
    expect(subjects).not.toContain("ecm_encounters");
    expect((await reporter.post("/api/reports/run", { subject: "ecm_encounters", columns: ["client_id"] })).status).toBe(403);

    const clientId = (await db.select({ c: participants.clientId }).from(participants).where(eq(participants.id, p.participantId)))[0]!.c;
    const request = {
      subject: "ecm_encounters",
      columns: ["client_id", "procedure_code", "modifier", "charge", "state"],
      filters: [{ column: "client_id", op: "eq", value: clientId }],
    };
    const run = await director.post("/api/reports/run", request);
    expect(run.status, JSON.stringify(run.body)).toBe(200);
    // Money stays a string, as everywhere else.
    expect(run.body.rows).toEqual([{ client_id: clientId, procedure_code: "G9012", modifier: "U2", charge: "127.50", state: "Waiting on note approval" }]);
    expect((await chw.post("/api/reports/run", request)).status).toBe(403); // CHWs don't build reports
    const otherCaseload = await signIn(app, (await staffWith(db, ["participants.read.own", "reports.run", "billing.view"])).email);
    const theirs = await otherCaseload.post("/api/reports/run", request);
    expect(theirs.status).toBe(200);
    expect(theirs.body.rows).toEqual([]);
    const enrollments = await director.post("/api/reports/run", { subject: "ecm_enrollments", columns: ["contract", "current"], groupBy: [] });
    expect(enrollments.status).toBe(200);
  });
});

describe("DHCS's code table", () => {
  type Code = {
    program: string;
    service: string;
    hcpcsCode: string;
    modifier: string | null;
    eventType: string | null;
    staffType: string | null;
    modality: string | null;
    unit: string | null;
    billingNote: string | null;
    dhcsGuidanceVersion: string;
  };
  const find = (codes: Code[], code: string, modifier: string | null) =>
    codes.find((c) => c.hcpcsCode === code && c.modifier === modifier);

  it("holds every ECM and Community Supports code in DHCS's January 2026 guidance, with its service and unit", async () => {
    const codes: Code[] = (await billing.get("/api/billing/setup")).body.codes;
    const cs = codes.filter((c) => c.program === "community_supports");
    expect(codes.filter((c) => c.program === "ecm")).toHaveLength(9);
    expect(cs).toHaveLength(42);
    expect(new Set(cs.map((c) => c.service)).size).toBe(15);
    expect(codes.every((c) => c.dhcsGuidanceVersion === "2026-01")).toBe(true);

    expect(find(codes, "H0044", "U2")).toMatchObject({
      service: "Housing Deposits",
      unit: "Per month",
      billingNote: "Report the deposit amounts",
    });
    expect(find(codes, "T1016", "U8,GQ")).toMatchObject({ unit: "Per 15 minutes" });
    expect(find(codes, "S9977", "U9")).toMatchObject({ service: "Medically Tailored Meals/Medically Supportive Food" });
    expect(find(codes, "G9012", "U8")).toMatchObject({ program: "ecm", unit: "Per attempt", service: "Enhanced Care Management" });
    // Nothing a note could be coded as: no kind, staff or delivery on any of them.
    expect(cs.every((c) => c.eventType === null && c.staffType === null && c.modality === null)).toBe(true);
  });

  it("is held by the database: one live row per code, and the ECM fields on ECM codes only", async () => {
    const base = { service: "Test", description: "Test", dhcsGuidanceVersion: "2026-01" };
    // The same code and modifier twice.
    await expect(
      db.insert(ecmHcpcsCodes).values({ ...base, program: "community_supports", hcpcsCode: "H0044", modifier: "U2" }),
    ).rejects.toThrow();
    // A Community Supports code that a note could be coded as.
    await expect(
      db.insert(ecmHcpcsCodes).values({ ...base, program: "community_supports", hcpcsCode: "Z0001", modifier: "U6", eventType: "core_service" }),
    ).rejects.toThrow();
    await expect(
      db.insert(ecmHcpcsCodes).values({ ...base, program: "community_supports", hcpcsCode: "Z0002", modifier: "U6", staffType: "clinical" }),
    ).rejects.toThrow();
    // An ECM code with no kind.
    await expect(db.insert(ecmHcpcsCodes).values({ ...base, program: "ecm", hcpcsCode: "Z0003", modifier: "U6" })).rejects.toThrow();
    const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM ecm_hcpcs_codes WHERE hcpcs_code LIKE 'Z000%'`)) as unknown as {
      n: number;
    }[];
    expect(n).toBe(0);
  });
});

describe("the billing form's choices", () => {
  type Offered = { hcpcsCode: string; modifier: string | null; eventType: string };
  const offered = async (noteId: string, as: Client = chw) => {
    const res = await as.get(`/api/notes/${noteId}/billing`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as { codes: Offered[]; diagnosisCodes: { code: string; name: string | null }[] };
  };
  const codes = (list: Offered[]) => list.map((c) => `${c.hcpcsCode}${c.modifier ? `-${c.modifier}` : ""}`).sort();

  it("offers only the ECM codes that fit the note's writer, and outreach only for a missed contact", async () => {
    const p = await enrolledClient();
    expect(codes((await offered(await note(p))).codes)).toEqual(["G9007", "G9012-U2", "G9012-U2,GQ", "G9012-U8", "G9012-U8,GQ"]);
    expect(codes((await offered(await note(p, director), director)).codes)).toEqual([
      "G9007",
      "G9008-U1",
      "G9008-U1,GQ",
      "G9008-U8",
      "G9008-U8,GQ",
    ]);
    const missed = await note(p, chw, { contactResult: "no_contact", body: "Called, no answer." });
    expect(codes((await offered(missed)).codes)).toEqual(["G9012-U8", "G9012-U8,GQ"]);
  });

  it("offers nothing for a note from before notes said whether clinical staff wrote them", async () => {
    const p = await enrolledClient();
    const n = await note(p);
    await db.update(notes).set({ authorClinical: null }).where(eq(notes.id, n));
    expect((await offered(n)).codes).toEqual([]);
  });

  it("offers NMBM's own diagnosis codes in their order, capitals, without retired ones", async () => {
    const admin = await signIn(app, (await staff(db, "system_administrator")).email);
    const add = (label: string, description?: string) =>
      admin.post("/api/admin/config/lists/diagnosis_codes/items", { label, description });
    const first = await add(" f32.9 ", "Major depressive disorder, single episode, unspecified");
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body.label).toBe("F32.9");
    const second = await add("E11.9", "Type 2 diabetes mellitus without complications");
    const gone = await add("I10");
    expect((await admin.post(`/api/admin/config/items/${gone.body.id}/retire`)).status).toBe(200);
    // A name where the code belongs, on adding and on renaming.
    expect((await add("Depression")).status).toBe(422);
    expect((await admin.patch(`/api/admin/config/items/${second.body.id}`, { label: "Diabetes" })).status).toBe(422);

    const p = await enrolledClient();
    const list = (await offered(await note(p))).diagnosisCodes.map((d) => d.code);
    expect(list.indexOf("F32.9")).toBeGreaterThanOrEqual(0);
    expect(list.indexOf("F32.9")).toBeLessThan(list.indexOf("E11.9"));
    expect(list).not.toContain("I10");
    // And the database holds the same shape.
    await expect(
      db.execute(
        sql`INSERT INTO config_list_items (list_key, label, created_by_id) VALUES ('diagnosis_codes', 'Not a code', ${directorId})`,
      ),
    ).rejects.toThrow();
  });
});

