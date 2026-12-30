import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, incomingReferrals, partnerReferralLinks } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import { startApp, signIn, client, type Client, type Response } from "./support/app.js";
import { staff, isoDaysAgo, unique } from "./support/fixtures.js";

let app: FastifyInstance;
let db: Db;
let admin: Client;
let intake: Client;
let chw: Client;
let chwId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  intake = await signIn(app, (await staff(db, "intake_specialist")).email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
});
afterAll(async () => {
  await admin?.put("/api/admin/settings/partner_referral_hourly_limit", { value: 20 });
  await app?.close();
});

// Each test sends its public requests from an address of its own, so
// the per-address limit only comes into it where a test means it to.
let lastAddress = 0;
const newAddress = () => `203.0.113.${++lastAddress}`;

async function partner(
  method: "GET" | "POST",
  token: string,
  payload?: object,
  opts: { address?: string; headers?: Record<string, string> } = {},
): Promise<Response & { raw: string }> {
  const res = await app.inject({
    method,
    url: `/api/partner-referrals/${token}`,
    remoteAddress: opts.address ?? newAddress(),
    headers: opts.headers,
    ...(payload ? { payload } : {}),
  });
  let body: unknown = res.body;
  try {
    body = res.json();
  } catch {
    // raw stands
  }
  return { status: res.statusCode, body, headers: res.headers, raw: res.body };
}

async function makeLink(extra: Record<string, unknown> = {}) {
  const res = await admin.post("/api/partner-links", {
    partnerName: unique("Harbor Clinic"),
    sourceType: "clinic",
    partnerContact: "Intake desk, (562) 555-0100",
    ...extra,
  });
  expect(res.status).toBe(201);
  return res.body as { link: { id: string; partnerName: string }; token: string };
}

const referral = (extra: Record<string, unknown> = {}) => ({
  firstName: unique("Rosa"),
  lastName: unique("Partnered"),
  dateOfBirth: "1984-02-29",
  additionalNeeds: "Housing navigation and a food pantry referral",
  consent: true,
  ...extra,
});

const referralsFrom = (linkId: string) =>
  db.select().from(incomingReferrals).where(eq(incomingReferrals.partnerLinkId, linkId));

describe("making partner links", () => {
  it("is the administrator's job, not intake's or a worker's, and needs a session", async () => {
    const body = { partnerName: "Somewhere", sourceType: "clinic" };
    expect((await intake.post("/api/partner-links", body)).status).toBe(403);
    expect((await chw.post("/api/partner-links", body)).status).toBe(403);
    expect((await intake.get("/api/partner-links")).status).toBe(403);
    expect((await client(app).post("/api/partner-links", body)).status).toBe(401);
    expect((await client(app).get("/api/partner-links")).status).toBe(401);
  });

  it("shows the secret once and stores only its hash", async () => {
    const { link, token } = await makeLink();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [row] = await db.select().from(partnerReferralLinks).where(eq(partnerReferralLinks.id, link.id));
    expect(row.tokenHash).not.toContain(token);
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    const listed = (await admin.get("/api/partner-links")).body as Record<string, unknown>[];
    const mine = listed.find((l) => l.id === link.id)!;
    expect(mine).toMatchObject({ state: "live", referralCount: 0, partnerName: link.partnerName });
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(JSON.stringify(listed)).not.toContain(row.tokenHash);
  });

  it("refuses a self-referral link and an expiry already past", async () => {
    expect((await admin.post("/api/partner-links", { partnerName: "Me", sourceType: "self" })).status).toBe(400);
    expect(
      (await admin.post("/api/partner-links", { partnerName: "Late", sourceType: "clinic", expiresOn: isoDaysAgo(1) })).status,
    ).toBe(400);
  });

  it("is audited when made, replaced and revoked", async () => {
    const { link } = await makeLink();
    const replaced = await admin.post(`/api/partner-links/${link.id}/replace`);
    expect(replaced.status).toBe(201);
    await admin.post(`/api/partner-links/${replaced.body.link.id}/revoke`);
    const actions = async (id: string) =>
      (await db.select().from(auditLog).where(eq(auditLog.entityId, id))).map((a) => a.action).sort();
    expect(await actions(link.id)).toEqual(["partner_link.created"]);
    expect(await actions(replaced.body.link.id)).toEqual(["partner_link.replaced", "partner_link.revoked"]);
  });
});

describe("a partner's link", () => {
  it("tells the partner only who the link is for, and the needs they can tick", async () => {
    const { link, token } = await makeLink();
    const res = await partner("GET", token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ partnerName: link.partnerName, needs: expect.any(Array) });
  });

  it("answers the same for a link that never existed, was revoked or has expired", async () => {
    const never = await partner("GET", "x".repeat(43));
    expect(never.status).toBe(404);

    const revoked = await makeLink();
    expect((await admin.post(`/api/partner-links/${revoked.link.id}/revoke`)).status).toBe(200);
    expect((await admin.post(`/api/partner-links/${revoked.link.id}/revoke`)).status).toBe(409);

    const expired = await makeLink({ expiresOn: isoDaysAgo(0) });
    // Works through its last day…
    expect((await partner("GET", expired.token)).status).toBe(200);
    // …and not the day after.
    await db.update(partnerReferralLinks).set({ expiresOn: isoDaysAgo(1) }).where(eq(partnerReferralLinks.id, expired.link.id));

    for (const token of [revoked.token, expired.token]) {
      const view = await partner("GET", token);
      const send = await partner("POST", token, referral());
      expect(view.status).toBe(404);
      expect(view.body).toEqual(never.body);
      expect(send.status).toBe(404);
      expect(send.body).toEqual(never.body);
    }
    expect(await referralsFrom(revoked.link.id)).toEqual([]);
    expect(await referralsFrom(expired.link.id)).toEqual([]);

    const listed = (await admin.get("/api/partner-links")).body as { id: string; state: string }[];
    expect(listed.find((l) => l.id === revoked.link.id)?.state).toBe("revoked");
    expect(listed.find((l) => l.id === expired.link.id)?.state).toBe("expired");
  });

  it("stops working when replaced, and the new one works for the same partner", async () => {
    const old = await makeLink();
    const res = await admin.post(`/api/partner-links/${old.link.id}/replace`);
    expect(res.body.link.partnerName).toBe(old.link.partnerName);
    expect(res.body.token).not.toBe(old.token);
    expect((await partner("POST", old.token, referral())).status).toBe(404);
    expect((await partner("POST", res.body.token, referral())).status).toBe(200);
  });
});

describe("sending a referral through a link", () => {
  it("starts a health plan's 72 hours the moment it's sent, and nobody can move that", async () => {
    const { link, token } = await makeLink({ sourceType: "health_plan" });
    expect((await partner("POST", token, referral())).status).toBe(200);
    const [row] = await referralsFrom(link.id);
    const detail = (await intake.get(`/api/incoming-referrals/${row.id}`)).body;
    expect(Math.abs(Date.parse(detail.receivedAt) - Date.now())).toBeLessThan(60_000);
    expect(detail.outreach.state).toBe("due");
    const moved = await intake.patch(`/api/incoming-referrals/${row.id}`, { receivedDate: "2026-01-02", receivedTime: "09:00" });
    expect(moved.status).toBe(409);
  });

  it("lands in intake's queue as new, from the partner, recorded by nobody at NMBM", async () => {
    const { link, token } = await makeLink({ sourceType: "hospital" });
    const sent = referral({
      phone: "562-555-0199",
      addressLine1: "100 Pine Ave",
      city: "Long Beach",
      state: "ca",
      postalCode: "90802",
      insurancePlan: "molina",
      referrerName: "Dana Lee",
      referrerPosition: "Discharge planner",
      referrerPhone: "562.555.0188",
      referrerEmail: "Dana@Example.org",
    });
    const res = await partner("POST", token, sent);
    expect(res.status).toBe(200);
    // Nothing that was sent comes back: a receipt and a reference only.
    expect(Object.keys(res.body).sort()).toEqual(["received", "reference"]);
    expect(res.body.reference).toMatch(/^[0-9A-F]{8}$/);
    expect(res.raw).not.toContain(sent.lastName);

    const [row] = await referralsFrom(link.id);
    const queue = (await intake.get("/api/incoming-referrals")).body as { id: string }[];
    expect(queue.map((r) => r.id)).toContain(row.id);
    const detail = (await intake.get(`/api/incoming-referrals/${row.id}`)).body;
    expect(detail).toMatchObject({
      status: "new",
      sourceType: "hospital",
      sourceName: link.partnerName,
      sourceContact: "Dana Lee (Discharge planner), (562) 555-0188, dana@example.org",
      firstName: sent.firstName,
      lastName: sent.lastName,
      dateOfBirth: "1984-02-29",
      phone: "5625550199",
      addressLine1: "100 Pine Ave",
      city: "Long Beach",
      state: "CA",
      postalCode: "90802",
      payer: "molina",
      insuranceProvider: null,
      reason: sent.additionalNeeds,
      additionalNeeds: sent.additionalNeeds,
      requestedNeeds: [],
      recordedByName: null,
      reference: res.body.reference,
    });
  });

  it("keeps a plan the list doesn't name, and the link's contact when the sender gives none", async () => {
    const { link, token } = await makeLink();
    await partner("POST", token, referral({ insuranceOther: "Anthem Blue Cross" }));
    const [row] = await referralsFrom(link.id);
    expect(row).toMatchObject({ payer: null, insuranceProvider: "Anthem Blue Cross", sourceContact: "Intake desk, (562) 555-0100" });
  });

  it("takes the sender's position, phone and email separately, checks them, and echoes neither when refused", async () => {
    const { link, token } = await makeLink();
    const bad = await partner("POST", token, referral({ referrerPhone: "555-01", referrerEmail: "dana-at-harbor" }));
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.fields).sort()).toEqual(["referrerEmail", "referrerPhone"]);
    expect(bad.raw).not.toContain("dana-at-harbor");
    expect(await referralsFrom(link.id)).toEqual([]);

    await partner("POST", token, referral({ referrerPosition: "Case manager", referrerEmail: "cm@example.org" }));
    const [row] = await referralsFrom(link.id);
    expect(row.sourceContact).toBe("Case manager, cm@example.org");
  });

  it("is audited against the link, with no actor and nothing about the person", async () => {
    const { link, token } = await makeLink();
    const sent = referral();
    await partner("POST", token, sent);
    const [row] = await referralsFrom(link.id);
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, row.id), eq(auditLog.action, "incoming_referral.received_from_partner")));
    expect(entry.actorUserId).toBeNull();
    expect(entry.detail).toBe(`partner link ${link.id}`);
  });

  it("needs a name, a date of birth and what they need, and says which is missing without echoing anything", async () => {
    const { link, token } = await makeLink();
    const secret = unique("Zebulon");
    const res = await partner("POST", token, {
      firstName: secret,
      lastName: "",
      dateOfBirth: "not a date",
      insurancePlan: `plan-${secret}`,
      phone: `555-${secret}`,
    });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.fields).sort()).toEqual(["consent", "dateOfBirth", "insurancePlan", "lastName", "needs", "phone"]);
    expect(res.raw).not.toContain(secret);
    expect(await referralsFrom(link.id)).toEqual([]);
  });

  it("refuses a birthday in the future", async () => {
    const { token } = await makeLink();
    const res = await partner("POST", token, referral({ dateOfBirth: "2999-01-01" }));
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.fields)).toEqual(["dateOfBirth"]);
  });

  it("keeps nothing when the hidden field is filled in, but answers as if it had", async () => {
    const { link, token } = await makeLink();
    const res = await partner("POST", token, referral({ website: "http://spam.example" }));
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["received", "reference"]);
    expect(await referralsFrom(link.id)).toEqual([]);
  });

  it("is refused from another site's page", async () => {
    const { link, token } = await makeLink();
    const res = await partner("POST", token, referral(), { headers: { origin: "https://elsewhere.example" } });
    expect(res.status).toBe(403);
    expect(await referralsFrom(link.id)).toEqual([]);
  });

  it("turns away a body far bigger than a referral", async () => {
    const { link, token } = await makeLink();
    const res = await partner("POST", token, referral({ additionalNeeds: "x".repeat(20_000) }));
    expect(res.status).toBe(413);
    expect(await referralsFrom(link.id)).toEqual([]);
  });

  it("can be admitted from, like any referral", async () => {
    const { link, token } = await makeLink();
    const sent = referral();
    await partner("POST", token, sent);
    const [row] = await referralsFrom(link.id);
    const res = await intake.post("/api/participants/intake", {
      firstName: sent.firstName,
      lastName: sent.lastName,
      dateOfBirth: sent.dateOfBirth,
      assignedWorkerId: chwId,
      startDate: isoDaysAgo(0),
      incomingReferralId: row.id,
    });
    expect(res.status).toBe(201);
    expect((await intake.get(`/api/incoming-referrals/${row.id}`)).body.status).toBe("admitted");
    const listed = (await admin.get("/api/partner-links")).body as { id: string; referralCount: number }[];
    expect(listed.find((l) => l.id === link.id)?.referralCount).toBe(1);
  });
});

describe("what the partner says they need, and that the person agreed", () => {
  async function addNeed(label: string) {
    const res = await admin.post("/api/admin/config/lists/partner_referral_needs/items", { label });
    expect(res.status).toBe(201);
    return res.body as { id: string; label: string };
  }

  it("offers the Settings list's current needs on the form, and nothing retired", async () => {
    const { token } = await makeLink();
    const kept = await addNeed(unique("Food assistance "));
    const retired = await addNeed(unique("Bus passes "));
    expect((await admin.post(`/api/admin/config/items/${retired.id}/retire`)).status).toBe(200);
    const view = (await partner("GET", token)).body as { needs: { id: string; label: string }[] };
    expect(view.needs.map((n) => n.id)).toContain(kept.id);
    expect(view.needs.map((n) => n.id)).not.toContain(retired.id);
    expect(Object.keys(view).sort()).toEqual(["needs", "partnerName"]);
  });

  it("keeps what was ticked as it read then, with anything written in, in one line for the queue", async () => {
    const { link, token } = await makeLink();
    const housing = await addNeed(unique("Housing navigation "));
    const food = await addNeed(unique("Food assistance "));
    const res = await partner("POST", token, referral({ needIds: [food.id, housing.id], additionalNeeds: "Needs a Spanish speaker" }));
    expect(res.status).toBe(200);
    // Renaming the item afterward doesn't change what the partner asked for.
    await admin.patch(`/api/admin/config/items/${housing.id}`, { label: unique("Renamed ") });
    const [row] = await referralsFrom(link.id);
    expect(row.requestedNeeds).toEqual([housing.label, food.label]);
    expect(row.additionalNeeds).toBe("Needs a Spanish speaker");
    expect(row.reason).toBe(`${housing.label}, ${food.label}. Needs a Spanish speaker`);
  });

  it("takes ticked needs alone, with no words", async () => {
    const { link, token } = await makeLink();
    const need = await addNeed(unique("Benefits help "));
    expect((await partner("POST", token, referral({ needIds: [need.id], additionalNeeds: "" }))).status).toBe(200);
    const [row] = await referralsFrom(link.id);
    expect(row).toMatchObject({ requestedNeeds: [need.label], additionalNeeds: null, reason: need.label });
  });

  it("needs something ticked or written", async () => {
    const { link, token } = await makeLink();
    const res = await partner("POST", token, referral({ needIds: [], additionalNeeds: "  " }));
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.fields)).toEqual(["needs"]);
    expect(await referralsFrom(link.id)).toEqual([]);
  });

  it("refuses a need that's retired, or from another list", async () => {
    const { link, token } = await makeLink();
    const retired = await addNeed(unique("Retired need "));
    await admin.post(`/api/admin/config/items/${retired.id}/retire`);
    const otherList = await admin.post("/api/admin/config/lists/referral_services/items", { label: unique("Service ") });
    for (const id of [retired.id, otherList.body.id, "00000000-0000-4000-8000-000000000000"]) {
      const res = await partner("POST", token, referral({ needIds: [id] }));
      expect(res.status).toBe(400);
      expect(Object.keys(res.body.fields)).toEqual(["needs"]);
    }
    expect(await referralsFrom(link.id)).toEqual([]);
  });

  it("accepts nothing without the partner confirming the person agreed, and records when they did", async () => {
    const { link, token } = await makeLink();
    for (const consent of [undefined, false, "yes"]) {
      const res = await partner("POST", token, referral({ consent }));
      expect(res.status).toBe(400);
      expect(Object.keys(res.body.fields)).toEqual(["consent"]);
    }
    expect(await referralsFrom(link.id)).toEqual([]);
    const before = Date.now();
    await partner("POST", token, referral());
    const [row] = await referralsFrom(link.id);
    expect(row.consentAttestedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("can't be stored through a link without that confirmation, even by the database", async () => {
    const { link } = await makeLink();
    await expect(
      db.insert(incomingReferrals).values({
        receivedDate: isoDaysAgo(0),
        sourceType: "clinic",
        firstName: "No",
        lastName: "Consent",
        reason: "x",
        partnerLinkId: link.id,
      }),
    ).rejects.toThrow(/incoming_referrals_partner_consent/);
  });
});

describe("limits", () => {
  it("caps how many referrals one link takes in an hour, even sent all at once", async () => {
    expect((await admin.put("/api/admin/settings/partner_referral_hourly_limit", { value: 3 })).status).toBe(200);
    try {
      const a = await makeLink();
      const b = await makeLink();
      const burst = await Promise.all(Array.from({ length: 6 }, () => partner("POST", a.token, referral())));
      expect(burst.filter((r) => r.status === 200)).toHaveLength(3);
      const refused = burst.filter((r) => r.status === 429);
      expect(refused).toHaveLength(3);
      expect(refused[0].headers["retry-after"]).toBe("3600");
      expect(await referralsFrom(a.link.id)).toHaveLength(3);
      // Another partner's link has its own count.
      expect((await partner("POST", b.token, referral())).status).toBe(200);
      // An hour on, the link takes referrals again.
      await db
        .update(incomingReferrals)
        .set({ createdAt: new Date(Date.now() - 61 * 60_000) })
        .where(eq(incomingReferrals.partnerLinkId, a.link.id));
      expect((await partner("POST", a.token, referral())).status).toBe(200);
    } finally {
      await admin.put("/api/admin/settings/partner_referral_hourly_limit", { value: 20 });
    }
  });

  it("caps how many requests one address makes, whatever the link", async () => {
    const address = newAddress();
    const statuses: number[] = [];
    for (let i = 0; i < 61; i += 1) statuses.push((await partner("GET", `guess-${i}`, undefined, { address })).status);
    expect(statuses.slice(0, 60).every((s) => s === 404)).toBe(true);
    expect(statuses[60]).toBe(429);
    // A real link from that address is turned away too, until the window passes…
    const { token } = await makeLink();
    expect((await partner("GET", token, undefined, { address })).status).toBe(429);
    // …and anyone else gets through.
    expect((await partner("GET", token)).status).toBe(200);
  });
});
