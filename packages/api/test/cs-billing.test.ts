import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { auditLog, csBillingLines, ecmEncounters, ecmHcpcsCodes, type Db } from "@nmbm/db";
import { and, eq, sql } from "drizzle-orm";
import { csPeriodOf, csUnitsFor, type CsService } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, admit, unique, isoDaysAgo } from "./support/fixtures.js";

// Community Supports billing (migration 0042): housing work logged under
// an authorization, and paid deposits, billed to the contract the
// authorization is under, on the same invoices as ECM. Over HTTP as
// several people, since who may do what is most of it.

let app: FastifyInstance;
let db: Db;
let director: Client; // authorizes, approves deposits, puts authorizations under contracts, voids billing
let directorId: string;
let billing: Client; // invoices and sets up
let chw: Client; // logs work and bills it on their own caseload
let chwId: string;
let otherChw: Client;
let contractId: string;
let otherContractId: string;

type Ids = { participantId: string; episodeId: string };
type Code = { id: string; hcpcsCode: string; modifier: string | null; unit: string | null; unitCount: string | null; rate: string | null };

beforeAll(async () => {
  ({ app, db } = await startApp());
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  billing = await signIn(app, (await staff(db, "billing_coordinator")).email);
  const c = await staff(db, "community_health_worker");
  chwId = c.id;
  chw = await signIn(app, c.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);

  const profile = await billing.put("/api/billing/profile", {
    legalName: "Next Move Best Move",
    npi: "1234567893",
    tin: "12-3456789",
    phone: "(310) 555-0100",
    address: "1 Main St",
    city: "Gardena",
    state: "CA",
    zip: "90247",
  });
  expect(profile.status, JSON.stringify(profile.body)).toBe(200);
  contractId = (
    await billing.post("/api/billing/contracts", { name: unique("Kaiser ILS "), payer: "kaiser", invoicePayerName: "Kaiser ILS", invoicePayerId: "ILS01" })
  ).body.id;
  otherContractId = (
    await billing.post("/api/billing/contracts", { name: unique("Molina CS "), payer: "molina", invoicePayerName: "Molina" })
  ).body.id;
  expect(contractId && otherContractId).toBeTruthy();
});
afterAll(async () => app?.close());

const client = () => admit(db, { workerId: chwId, actorId: directorId, startDate: isoDaysAgo(60) });

async function authorized(p: Ids, service: CsService, contract: string | null = contractId) {
  const req = await director.post(`/api/participants/${p.participantId}/cs-authorizations`, { service, requestedDate: isoDaysAgo(40), plan: "kaiser" });
  expect(req.status, JSON.stringify(req.body)).toBe(201);
  const res = await director.post(`/api/cs-authorizations/${req.body.id}/decision`, {
    decision: "approved",
    decisionDate: isoDaysAgo(35),
    authorizationNumber: unique("ILS-"),
    startDate: isoDaysAgo(35),
    endDate: isoDaysAgo(-60),
    ...(service === "housing_deposits" ? { amountAuthorized: "3000.00" } : {}),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  if (contract) {
    const put = await director.put(`/api/cs-authorizations/${req.body.id}/contract`, { contractId: contract });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  }
  return { id: req.body.id as string, number: res.body.authorizationNumber as string };
}

async function work(p: Ids, authorizationId: string, minutes = 50, serviceDate = isoDaysAgo(3)) {
  const res = await chw.post(`/api/participants/${p.participantId}/housing-services`, {
    authorizationId,
    serviceDate,
    minutes,
    activity: "housing_search",
    contactMethod: "in_person",
    note: "Viewed two units.",
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.service.id as string;
}

async function paidDeposit(p: Ids, authorizationId: string, amount = "1250.00", paidDate = isoDaysAgo(2)) {
  const req = await chw.post(`/api/participants/${p.participantId}/housing-deposits`, {
    authorizationId,
    purpose: "security_deposit",
    payee: "Pine Ave Apartments",
    amount,
  });
  expect(req.status, JSON.stringify(req.body)).toBe(201);
  const id = req.body.id as string;
  expect((await director.post(`/api/housing-deposits/${id}/decision`, { decision: "approved" })).status).toBe(200);
  if (paidDate) expect((await director.post(`/api/housing-deposits/${id}/paid`, { paidDate, paymentReference: unique("CHK-") })).status).toBe(200);
  return id;
}

const options = async (serviceId: string, as: Client = chw) => (await as.get(`/api/housing-services/${serviceId}/billing`)).body;
const codeOf = (codes: Code[], hcpcs: string, modifier = "U6") => codes.find((c) => c.hcpcsCode === hcpcs && c.modifier === modifier)!;

const bill = (serviceId: string, hcpcsCodeId: string, extra: Record<string, unknown> = {}, as: Client = chw) =>
  as.post(`/api/housing-services/${serviceId}/billing`, { hcpcsCodeId, placeOfService: "12", diagnosisCodes: ["Z59.01"], ...extra });

describe("units, worked out with no database", () => {
  it("bills 15-minute units by the 8-minute rule, and per diem, month or service as one", () => {
    expect(csUnitsFor("Per 15 minutes", 7)).toBeNull();
    expect(csUnitsFor("Per 15 minutes", 8)).toBe("1");
    expect(csUnitsFor("Per 15 minutes", 22)).toBe("1");
    expect(csUnitsFor("Per 15 minutes", 23)).toBe("2");
    expect(csUnitsFor("Per 15 minutes", 50)).toBe("3");
    expect(csUnitsFor("Per 15 minutes", 53)).toBe("4");
    expect(csUnitsFor("Per diem", 5)).toBe("1");
    expect(csUnitsFor("Per month", 600)).toBe("1");
    expect(csUnitsFor("Per service", 10)).toBe("1");
    expect(csUnitsFor("Per meal", 10)).toBeNull();
    expect(csPeriodOf("Per diem", "2026-12-03")).toBe("2026-12-03");
    expect(csPeriodOf("Per month", "2026-12-03")).toBe("2026-12");
    expect(csPeriodOf("Per 15 minutes", "2026-12-03")).toBeNull();
  });
});

describe("which contract an authorization bills under", () => {
  it("is set by whoever enrolls, on records they can write, audited, and a retired contract takes nothing new", async () => {
    const p = await client();
    const auth = await authorized(p, "housing_tenancy_sustaining", null);
    expect((await chw.put(`/api/cs-authorizations/${auth.id}/contract`, { contractId })).status).toBe(403);
    expect((await director.put(`/api/cs-authorizations/${auth.id}/contract`, { contractId: "not-a-uuid" })).status).toBe(400);
    const set = await director.put(`/api/cs-authorizations/${auth.id}/contract`, { contractId });
    expect(set.status).toBe(200);
    expect(set.body.contractId).toBe(contractId);
    const shown = (await chw.get(`/api/participants/${p.participantId}/housing`)).body;
    expect(shown.authorizations[0].contractId).toBe(contractId);
    const [audit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "billing.cs_authorization_contract"), eq(auditLog.entityId, p.participantId)));
    expect(audit?.detail).toContain(auth.number);

    const retired = (await billing.post("/api/billing/contracts", { name: unique("Old "), payer: "kaiser", invoicePayerName: "Old" })).body.id;
    await billing.patch(`/api/billing/contracts/${retired}`, { active: false });
    const refused = await director.put(`/api/cs-authorizations/${auth.id}/contract`, { contractId: retired });
    expect(refused.status).toBe(422);
    expect(refused.body.message).toMatch(/retired/);
    expect((await director.put(`/api/cs-authorizations/${auth.id}/contract`, { contractId: null })).body.contractId).toBeNull();
  });
});

describe("billing a logged housing service", () => {
  it("offers only DHCS's codes for the authorization's service, with the units each would bill", async () => {
    const p = await client();
    const tenancy = await authorized(p, "housing_tenancy_sustaining");
    const sid = await work(p, tenancy.id, 50);
    const o = await options(sid);
    expect(o.csService).toBe("housing_tenancy_sustaining");
    expect(o.contractId).toBe(contractId);
    expect(o.codes.map((c: Code) => c.hcpcsCode).sort()).toEqual(["T2040", "T2041", "T2050", "T2051"]);
    expect(codeOf(o.codes, "T2040").unitCount).toBe("3");
    expect(codeOf(o.codes, "T2050").unitCount).toBe("1");

    const navigation = await authorized(p, "housing_transition_navigation");
    const nav = await options(await work(p, navigation.id, 30));
    // Outreach (T1016) is billed only before services start, so it isn't offered here.
    expect(nav.codes.map((c: Code) => c.hcpcsCode).sort()).toEqual(["H0043", "H2016"]);

    // A code from another service is refused, whatever the browser sends.
    const wrong = await bill(sid, codeOf(nav.codes, "H0043").id, { unitCost: "10" });
    expect(wrong.status).toBe(422);
    expect(wrong.body.message).toMatch(/Housing Tenancy/);
  });

  it("works out units and charge on the server, takes the contract's rate, and asks for a cost without one", async () => {
    const p = await client();
    const auth = await authorized(p, "housing_tenancy_sustaining");
    const sid = await work(p, auth.id, 50);
    const t2040 = codeOf((await options(sid)).codes, "T2040");

    const noRate = await bill(sid, t2040.id);
    expect(noRate.status).toBe(422);
    expect(noRate.body.message).toMatch(/no rate/);

    expect((await billing.post("/api/billing/cs-rates", { contractId, hcpcsCodeId: t2040.id, rate: "21.15" })).status).toBe(201);
    expect(codeOf((await options(sid)).codes, "T2040").rate).toBe("21.15");
    // Units sent are ignored: what's billed is what was logged.
    const res = await bill(sid, t2040.id, { unitCount: "40" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ unitCount: "3.00", unitCost: "21.15", chargeAmount: "63.45", state: "ready", minutes: 50 });

    const short = await work(p, auth.id, 7);
    const refused = await bill(short, t2040.id);
    expect(refused.status).toBe(422);
    expect(refused.body.message).toMatch(/8 minutes/);
  });

  it("needs a diagnosis code, as DHCS's invoice does", async () => {
    const p = await client();
    const auth = await authorized(p, "housing_tenancy_sustaining");
    const sid = await work(p, auth.id);
    const code = codeOf((await options(sid)).codes, "T2050");
    const res = await bill(sid, code.id, { diagnosisCodes: [], unitCost: "100" });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/diagnosis/);
  });

  it("bills a piece of work once, a per-diem code once a day, and voiding lets it be billed again", async () => {
    const p = await client();
    const auth = await authorized(p, "housing_tenancy_sustaining");
    const day = isoDaysAgo(4);
    const first = await work(p, auth.id, 40, day);
    const second = await work(p, auth.id, 20, day);
    const perDiem = codeOf((await options(first)).codes, "T2050");
    const line = await bill(first, perDiem.id, { unitCost: "95" });
    expect(line.status).toBe(201);
    expect((await bill(first, perDiem.id, { unitCost: "95" })).status).toBe(409);
    const sameDay = await bill(second, perDiem.id, { unitCost: "95" });
    expect(sameDay.status).toBe(409);
    expect(sameDay.body.message).toMatch(/by the day/);
    // Another code that day is fine.
    expect((await bill(second, codeOf((await options(second)).codes, "T2040").id, { unitCost: "20" })).status).toBe(201);

    expect((await chw.post(`/api/cs-billing-lines/${line.body.id}/void`, { reason: "Wrong code" })).status).toBe(403);
    const voided = await director.post(`/api/cs-billing-lines/${line.body.id}/void`, { reason: "Wrong code" });
    expect(voided.body.state).toBe("voided");
    expect((await director.post(`/api/cs-billing-lines/${line.body.id}/void`, { reason: "Again" })).status).toBe(409);
    expect((await bill(first, codeOf((await options(first)).codes, "T2041").id, { unitCost: "20" })).status).toBe(201);
    const shown = await options(first);
    expect(shown.lines.map((l: { state: string }) => l.state).sort()).toEqual(["ready", "voided"]);
  });

  it("is corrected before it's invoiced, keeping the cost unless the code changes", async () => {
    const p = await client();
    const auth = await authorized(p, "housing_tenancy_sustaining");
    const sid = await work(p, auth.id, 30);
    const codes = (await options(sid)).codes as Code[];
    const line = (await bill(sid, codeOf(codes, "T2040").id, { unitCost: "20" })).body;
    const place = await chw.patch(`/api/cs-billing-lines/${line.id}`, { placeOfService: "04", homelessnessIndicator: true });
    expect(place.body).toMatchObject({ placeOfService: "04", homelessnessIndicator: true, unitCost: "20.00", chargeAmount: "40.00" });
    const recoded = await chw.patch(`/api/cs-billing-lines/${line.id}`, { hcpcsCodeId: codeOf(codes, "T2051").id, unitCost: "150" });
    expect(recoded.body).toMatchObject({ hcpcsCode: "T2051", unitCount: "1.00", chargeAmount: "150.00" });
    expect((await chw.patch(`/api/cs-billing-lines/${line.id}`, { diagnosisCodes: [] })).status).toBe(422);
    expect((await chw.patch(`/api/cs-billing-lines/${line.id}`, {})).status).toBe(400);
  });

  it("is only for records the biller can write, and out of reach answers as missing", async () => {
    const p = await client();
    const auth = await authorized(p, "housing_tenancy_sustaining");
    const sid = await work(p, auth.id);
    const code = codeOf((await options(sid)).codes, "T2050");
    expect((await otherChw.get(`/api/housing-services/${sid}/billing`)).status).toBe(404);
    expect((await bill(sid, code.id, { unitCost: "90" }, otherChw)).status).toBe(404);
    const line = (await bill(sid, code.id, { unitCost: "90" })).body;
    expect((await otherChw.patch(`/api/cs-billing-lines/${line.id}`, { placeOfService: "11" })).status).toBe(404);
    expect((await director.get(`/api/housing-services/${sid}/billing`)).status).toBe(200);
    expect((await chw.get(`/api/housing-services/00000000-0000-0000-0000-000000000000/billing`)).status).toBe(404);
  });

  it("keeps billed work from being voided until its billing is", async () => {
    const p = await client();
    const auth = await authorized(p, "housing_tenancy_sustaining");
    const sid = await work(p, auth.id);
    const line = (await bill(sid, codeOf((await options(sid)).codes, "T2050").id, { unitCost: "90" })).body;
    const refused = await chw.post(`/api/housing-services/${sid}/void`, { reason: "Entered twice" });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/billed/);
    await director.post(`/api/cs-billing-lines/${line.id}/void`, { reason: "Entered twice" });
    expect((await chw.post(`/api/housing-services/${sid}/void`, { reason: "Entered twice" })).status).toBe(200);
    expect((await bill(sid, codeOf((await options(sid)).codes, "T2050").id, { unitCost: "90" })).status).toBe(409);
  });
});

describe("billing a paid deposit", () => {
  it("bills H0044 U2, one unit, for the amount paid, and only once it's paid", async () => {
    const p = await client();
    const auth = await authorized(p, "housing_deposits");
    const unpaid = await paidDeposit(p, auth.id, "400.00", "");
    const early = await chw.post(`/api/housing-deposits/${unpaid}/billing`, { placeOfService: "12", diagnosisCodes: ["Z59.01"] });
    expect(early.status).toBe(422);
    expect(early.body.message).toMatch(/paid/);

    // Paid the day it's approved: payment can't come before approval.
    const dep = await paidDeposit(p, auth.id, "1250.50", isoDaysAgo(0));
    const o = (await chw.get(`/api/housing-deposits/${dep}/billing`)).body;
    expect(o.codes.map((c: Code) => `${c.hcpcsCode} ${c.modifier}`)).toEqual(["H0044 U2"]);
    const res = await chw.post(`/api/housing-deposits/${dep}/billing`, { placeOfService: "12", diagnosisCodes: ["Z59.01"], unitCost: "1" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ hcpcsCode: "H0044", modifier: "U2", unitCount: "1.00", unitCost: "1250.50", chargeAmount: "1250.50", serviceDate: isoDaysAgo(0) });
    expect((await chw.patch(`/api/cs-billing-lines/${res.body.id}`, { unitCost: "1" })).status).toBe(422);
  });
});

describe("Community Supports invoices", () => {
  it("take ready lines under the contract in the period, leave out what has no contract, and file DHCS's layout with the authorization number", async () => {
    const p = await client();
    const auth = await authorized(p, "housing_tenancy_sustaining");
    const sid = await work(p, auth.id, 50, isoDaysAgo(3));
    const line = (await bill(sid, codeOf((await options(sid)).codes, "T2050").id, { unitCost: "100" })).body;
    const stray = await authorized(p, "housing_transition_navigation", null);
    const strayWork = await work(p, stray.id, 30, isoDaysAgo(3));
    const strayLine = (await bill(strayWork, codeOf((await options(strayWork)).codes, "H0043").id, { unitCost: "80" })).body;
    expect(strayLine.state).toBe("no_contract");
    const other = await authorized(p, "housing_transition_navigation", otherContractId);
    const otherWork = await work(p, other.id, 30, isoDaysAgo(4));
    const otherLine = await bill(otherWork, codeOf((await options(otherWork)).codes, "H2016").id, { unitCost: "70" });
    expect(otherLine.status, JSON.stringify(otherLine.body)).toBe(201);

    const period = { program: "community_supports", contractId, periodStart: isoDaysAgo(10), periodEnd: isoDaysAgo(0) };
    // An ECM invoice never takes Community Supports work.
    const ecm = await billing.post("/api/billing/invoices/preview", { ...period, program: "ecm" });
    expect(ecm.body.encounterCount).toBe(0);
    const preview = (await billing.post("/api/billing/invoices/preview", period)).body;
    expect(preview.withoutContract).toBeGreaterThanOrEqual(1);
    expect(preview.encounterCount).toBeGreaterThanOrEqual(1);
    expect((await chw.post("/api/billing/invoices", period)).status).toBe(403);

    const made = await billing.post("/api/billing/invoices", period);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.program).toBe("community_supports");
    const after = (await chw.get(`/api/participants/${p.participantId}/billing`)).body.csLines as { id: string; state: string; invoiceNumber: string | null; contractName: string }[];
    expect(after.find((l) => l.id === line.id)).toMatchObject({ state: "invoiced", invoiceNumber: made.body.invoiceNumber });
    expect(after.find((l) => l.id === strayLine.id)?.state).toBe("no_contract");
    expect(after.filter((l) => l.state === "ready")).toHaveLength(1); // the other contract's

    const file = await billing.post(`/api/billing/invoices/${made.body.id}/file`, {});
    expect(file.headers["content-disposition"]).toContain("community-supports-invoice-");
    const text = file.body as unknown as string;
    const [head, ...rows] = text.trim().split(/\r?\n/);
    expect(head).toMatch(/Procedure code/);
    expect(head!.endsWith("Authorization number")).toBe(true);
    const mine = rows.find((r) => r.includes(auth.number))!;
    expect(mine).toContain("T2050");
    expect(mine).toContain("Housing Tenancy and Sustaining Services");
    expect(mine).toContain("Kaiser ILS");

    // On an invoice: corrections refused, void allowed; voiding the
    // invoice frees what's still live for the next one.
    expect((await chw.patch(`/api/cs-billing-lines/${line.id}`, { placeOfService: "11" })).status).toBe(409);
    const list = (await billing.get("/api/billing/invoices")).body as { id: string; program: string }[];
    expect(list.find((i) => i.id === made.body.id)?.program).toBe("community_supports");
    expect((await billing.patch(`/api/billing/invoices/${made.body.id}`, { status: "voided" })).status).toBe(200);
    const freed = (await chw.get(`/api/participants/${p.participantId}/billing`)).body.csLines as { id: string; state: string }[];
    expect(freed.find((l) => l.id === line.id)?.state).toBe("ready");
    const again = await billing.post("/api/billing/invoices", period);
    expect(again.status).toBe(201);
  });

  it("refuses an invoice with nothing ready, saying why", async () => {
    const res = await billing.post("/api/billing/invoices", { program: "community_supports", contractId, periodStart: "2020-01-01", periodEnd: "2020-01-31" });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/Community Supports/);
  });
});

describe("rates", () => {
  it("are kept by billing.configure, a new one retiring the old, and only for Community Supports codes", async () => {
    const codes = (await billing.get("/api/billing/setup")).body.codes as (Code & { program: string })[];
    const t2041 = codes.find((c) => c.hcpcsCode === "T2041" && c.modifier === "U6")!;
    const ecm = codes.find((c) => c.program === "ecm")!;
    expect((await director.post("/api/billing/cs-rates", { contractId: otherContractId, hcpcsCodeId: t2041.id, rate: "20" })).status).toBe(403);
    const notCs = await billing.post("/api/billing/cs-rates", { contractId: otherContractId, hcpcsCodeId: ecm.id, rate: "20" });
    expect(notCs.status, JSON.stringify(notCs.body)).toBe(422);
    expect((await billing.post("/api/billing/cs-rates", { contractId: otherContractId, hcpcsCodeId: t2041.id, rate: "20.001" })).status).toBe(400);
    const first = await billing.post("/api/billing/cs-rates", { contractId: otherContractId, hcpcsCodeId: t2041.id, rate: "20" });
    const second = await billing.post("/api/billing/cs-rates", { contractId: otherContractId, hcpcsCodeId: t2041.id, rate: "22.50" });
    expect(second.status).toBe(201);
    const live = (await billing.get("/api/billing/setup")).body.csRates as { id: string; contractId: string; hcpcsCodeId: string; rate: string }[];
    const mine = live.filter((r) => r.contractId === otherContractId && r.hcpcsCodeId === t2041.id);
    expect(mine).toEqual([expect.objectContaining({ id: second.body.id, rate: "22.50" })]);
    const rows = await db.execute(sql`select retired_at from cs_rates where id = ${first.body.id}::uuid`);
    expect((rows as unknown as { retired_at: Date | null }[])[0]!.retired_at).not.toBeNull();
    expect((await billing.post(`/api/billing/cs-rates/${second.body.id}/retire`, {})).status).toBe(200);
    expect((await billing.post(`/api/billing/cs-rates/${second.body.id}/retire`, {})).status).toBe(409);
  });
});

describe("the database's own checks", () => {
  it("holds a line to its work's client and authorization, a Community Supports code, and a Community Supports invoice", async () => {
    const p = await client();
    const q = await client();
    const auth = await authorized(p, "housing_tenancy_sustaining");
    const sid = await work(p, auth.id);
    const line = (await bill(sid, codeOf((await options(sid)).codes, "T2050").id, { unitCost: "90" })).body;
    await expect(db.update(csBillingLines).set({ participantId: q.participantId }).where(eq(csBillingLines.id, line.id))).rejects.toThrow();
    const [ecmCode] = await db.select().from(ecmHcpcsCodes).where(eq(ecmHcpcsCodes.program, "ecm")).limit(1);
    await expect(db.update(csBillingLines).set({ hcpcsCodeId: ecmCode!.id }).where(eq(csBillingLines.id, line.id))).rejects.toThrow();
    await expect(db.update(csBillingLines).set({ depositId: line.id }).where(eq(csBillingLines.id, line.id))).rejects.toThrow();
    await expect(db.update(csBillingLines).set({ chargeAmount: "1.00" }).where(eq(csBillingLines.id, line.id))).rejects.toThrow();

    const invoice = (await db.execute(sql`
      insert into ecm_invoices (contract_id, period_start, period_end, invoice_number, invoice_date, total_amount, encounter_count, file_csv, generated_by_id)
      values (${contractId}::uuid, '2020-01-01', '2020-01-31', '9999999901', '2020-02-01', 0, 1, '', ${directorId}::uuid) returning id
    `)) as unknown as { id: string }[];
    await expect(db.update(csBillingLines).set({ invoiceId: invoice[0]!.id }).where(eq(csBillingLines.id, line.id))).rejects.toThrow();
    const [encounter] = await db.select({ id: ecmEncounters.id }).from(ecmEncounters).limit(1);
    const csInvoice = (await db.execute(sql`
      insert into ecm_invoices (contract_id, program, period_start, period_end, invoice_number, invoice_date, total_amount, encounter_count, file_csv, generated_by_id)
      values (${contractId}::uuid, 'community_supports', '2020-01-01', '2020-01-31', '9999999902', '2020-02-01', 0, 1, '', ${directorId}::uuid) returning id
    `)) as unknown as { id: string }[];
    if (encounter) {
      await expect(db.update(ecmEncounters).set({ invoiceId: csInvoice[0]!.id }).where(eq(ecmEncounters.id, encounter.id))).rejects.toThrow();
    }
    expect((await db.update(csBillingLines).set({ invoiceId: csInvoice[0]!.id }).where(eq(csBillingLines.id, line.id)).returning()).length).toBe(1);
  });

  it("audits recording, correcting and voiding, against the client", async () => {
    const actions = (await db.select({ action: auditLog.action }).from(auditLog).where(sql`${auditLog.action} like 'billing.cs_%'`)).map(
      (r) => r.action,
    );
    for (const a of ["billing.cs_line_recorded", "billing.cs_line_corrected", "billing.cs_line_voided", "billing.cs_rate_set", "billing.cs_rate_retired"]) {
      expect(actions).toContain(a);
    }
  });
});
