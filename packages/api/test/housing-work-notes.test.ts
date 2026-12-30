import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq, sql } from "drizzle-orm";
import { auditLog, configListItems, csAuthorizations, housingServices, notes, participants, type Db } from "@nmbm/db";
import { coveringAuthorizations, type CsService } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, admit, unique, isoDaysAgo, textTemplate } from "./support/fixtures.js";

// Housing work written as a note (migration 0055): a note for a service the
// administrator counts as housing work goes on the housing log under an
// authorization that covers it, waits until there is one, and its billing
// follows it. Over HTTP as several people.

let app: FastifyInstance;
let db: Db;
let admin: Client;
let director: Client; // authorizes, contracts
let directorId: string;
let supervisor: Client; // approves notes
let billing: Client;
let chw: Client;
let chwId: string;
let otherChw: Client;
let contractId: string;
let templateId: string;

const ids = { housing: "", search: "", either: "", stable: "", plain: "" };

type P = { participantId: string; episodeId: string };

const ok = (r: { status: number; body: unknown }, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body as any;
};

beforeAll(async () => {
  ({ app, db } = await startApp());
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  supervisor = await signIn(app, (await staff(db, "program_manager")).email);
  billing = await signIn(app, (await staff(db, "billing_coordinator")).email);
  const c = await staff(db, "community_health_worker");
  chwId = c.id;
  chw = await signIn(app, c.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
  templateId = await textTemplate(db, directorId);

  ok(
    await billing.put("/api/billing/profile", {
      legalName: "Next Move Best Move", npi: "1234567893", tin: "12-3456789", phone: "(310) 555-0100",
      address: "1 Main St", city: "Gardena", state: "CA", zip: "90247",
    }),
  );
  contractId = ok(
    await billing.post("/api/billing/contracts", { name: unique("ILS "), payer: "kaiser", invoicePayerName: "ILS", invoicePayerId: "ILS01", unitRate: "50.00" }),
    201,
  ).id;

  const add = async (label: string, extra: object = {}) =>
    ok(await admin.post("/api/admin/config/lists/note_services/items", { label: unique(label), ...extra }), 201).id as string;
  ids.housing = await add("Housing ");
  ids.plain = await add("Food ", { parentId: ids.housing });
  ids.search = await add("Search ", { parentId: ids.housing, housingWork: { services: ["housing_transition_navigation"], activity: "housing_search" } });
  ids.stable = await add("Stability ", { parentId: ids.housing, housingWork: { services: ["housing_tenancy_sustaining"], activity: "tenancy_education" } });
  tenancy.serviceId = ids.stable;
  ids.either = await add("Landlord ", {
    parentId: ids.housing,
    housingWork: { services: ["housing_transition_navigation", "housing_tenancy_sustaining"], activity: "landlord_engagement" },
  });
});
// Other files log housing work with no service counting as it.
afterAll(async () => {
  if (db) await db.update(configListItems).set({ housingServices: null, housingActivity: null });
  await app?.close();
});

const client = (start = isoDaysAgo(60)): Promise<P> => admit(db, { workerId: chwId, actorId: directorId, startDate: start });

const requested = async (p: P, service: CsService = "housing_transition_navigation") =>
  ok(await director.post(`/api/participants/${p.participantId}/cs-authorizations`, { service, requestedDate: isoDaysAgo(40), plan: "kaiser" }), 201)
    .id as string;
const approve = async (id: string, from = isoDaysAgo(35), to = isoDaysAgo(-60), extra: object = {}) =>
  ok(
    await director.post(`/api/cs-authorizations/${id}/decision`, {
      decision: "approved", decisionDate: isoDaysAgo(1), authorizationNumber: unique("ILS-"), startDate: from, endDate: to, ...extra,
    }),
  );
async function authorized(p: P, service: CsService = "housing_transition_navigation", from?: string, to?: string) {
  const id = await requested(p, service);
  await approve(id, from, to);
  ok(await director.put(`/api/cs-authorizations/${id}/contract`, { contractId }));
  return id;
}

const send = (p: P, extra: Record<string, unknown> = {}, as: Client = chw) =>
  as.post("/api/notes", {
    participantId: p.participantId,
    episodeId: p.episodeId,
    templateId,
    contactResult: "contacted",
    body: "Viewed two units.",
    serviceDate: isoDaysAgo(3),
    serviceId: ids.search,
    workMinutes: 50,
    workMethod: "in_person",
    ...extra,
  });
const write = async (p: P, extra: Record<string, unknown> = {}, as: Client = chw) => ok(await send(p, extra, as), 201);
const housing = async (p: P, as: Client = chw) => ok(await as.get(`/api/participants/${p.participantId}/housing`));
const live = (h: any) => h.services.filter((s: any) => !s.voidedAt);
const edit = (id: string, change: object, as: Client = chw) => as.patch(`/api/notes/${id}`, change);
const signOff = async (id: string) => ok(await supervisor.post(`/api/notes/${id}/approve`, {}));

async function codes(serviceId: string) {
  return (await chw.get(`/api/housing-services/${serviceId}/billing`)).body.codes as { id: string; hcpcsCode: string; modifier: string; unit: string }[];
}
async function bill(serviceId: string, unit = "Per 15 minutes") {
  const code = (await codes(serviceId)).find((c) => c.unit === unit)!;
  expect(code, unit).toBeTruthy();
  return ok(
    await chw.post(`/api/housing-services/${serviceId}/billing`, { hcpcsCodeId: code.id, placeOfService: "12", diagnosisCodes: ["Z59.01"], unitCost: "20.00" }),
    201,
  );
}
const linesOf = async (p: P) => (await billing.get(`/api/participants/${p.participantId}/billing`)).body.csLines as any[];
// Billed by the quarter hour, which navigation's codes aren't.
const tenancy: { serviceId?: string } = {};
const invoice = (extra: object = {}) => ({ program: "community_supports", contractId, periodStart: isoDaysAgo(12), periodEnd: isoDaysAgo(12), ...extra });

describe("which authorizations cover a piece of work", () => {
  const base = { episodeId: "e", service: "housing_transition_navigation", status: "approved", startDate: "2026-11-01", endDate: "2026-11-30", endedDate: null, voidedAt: null } as const;
  const work = { episodeId: "e", serviceDate: "2026-11-30", services: ["housing_transition_navigation"] as CsService[] };
  it("needs one approved, for the stay and service, on its first to last covered day", () => {
    const covers = (a: object, w: object = {}) => coveringAuthorizations([{ id: "a", ...base, ...a }], { ...work, ...w }).length === 1;
    expect(covers({})).toBe(true);
    expect(covers({}, { serviceDate: "2026-11-01" })).toBe(true);
    expect(covers({}, { serviceDate: "2026-10-31" })).toBe(false);
    expect(covers({}, { serviceDate: "2026-12-01" })).toBe(false);
    expect(covers({ endedDate: "2026-11-29" })).toBe(false);
    expect(covers({ status: "requested" })).toBe(false);
    expect(covers({ voidedAt: new Date() })).toBe(false);
    expect(covers({ episodeId: "earlier" })).toBe(false);
    expect(covers({ service: "housing_tenancy_sustaining" })).toBe(false);
  });
});

describe("the setting", () => {
  it("is for note services with nothing under them, and is audited", async () => {
    const link = { services: ["housing_transition_navigation"], activity: "housing_search" };
    expect((await admin.patch(`/api/admin/config/items/${ids.housing}`, { housingWork: link })).status).toBe(422);
    expect((await admin.post("/api/admin/config/lists/note_services/items", { label: unique("x"), parentId: ids.housing, housingWork: { services: [], activity: "housing_search" } })).status).toBe(400);
    expect((await admin.post("/api/admin/config/lists/note_services/items", { label: unique("x"), housingWork: { ...link, services: ["housing_deposits"] } })).status).toBe(400);
    expect((await admin.post("/api/admin/config/lists/client_tags/items", { label: unique("x"), housingWork: link })).status).toBe(422);
    expect((await chw.patch(`/api/admin/config/items/${ids.plain}`, { housingWork: link })).status).toBe(403);

    const alone = ok(await admin.post("/api/admin/config/lists/note_services/items", { label: unique("Alone "), housingWork: link }), 201);
    expect(alone).toMatchObject({ housingServices: ["housing_transition_navigation"], housingActivity: "housing_search" });
    // Nothing goes under a service that counts itself, added or moved.
    expect((await admin.post("/api/admin/config/lists/note_services/items", { label: unique("x"), parentId: alone.id })).status).toBe(422);
    expect((await admin.patch(`/api/admin/config/items/${ids.plain}`, { parentId: alone.id })).status).toBe(422);
    const off = ok(await admin.patch(`/api/admin/config/items/${alone.id}`, { housingWork: null }));
    expect(off.housingServices).toBeNull();
    const [last] = (await db.select().from(auditLog).where(and(eq(auditLog.entityId, alone.id), eq(auditLog.action, "config.item_changed")))).slice(-1);
    expect(last!.detail).toContain("doesn't count as housing work");
    // Changing something else leaves it alone.
    const renamed = ok(await admin.patch(`/api/admin/config/items/${ids.search}`, { description: unique("d") }));
    expect(renamed.housingActivity).toBe("housing_search");
    const lists = ok(await chw.get("/api/config/lists"));
    expect(lists.note_services.find((i: any) => i.id === ids.search).housingServices).toEqual(["housing_transition_navigation"]);
  });
});

describe("what a housing work note says", () => {
  it("takes minutes and how, both or it's refused, and only on housing work that reached them", async () => {
    const p = await client();
    expect((await send(p, { workMinutes: null })).status).toBe(422);
    expect((await send(p, { workMethod: null })).status).toBe(422);
    expect((await send(p, { workMethod: "collateral" })).status).toBe(422);
    expect((await send(p, { workMinutes: 721 })).status).toBe(400);
    expect((await send(p, { workMinutes: 0 })).status).toBe(400);
    expect((await send(p, { serviceId: ids.plain })).status).toBe(422);
    expect((await send(p, { contactResult: "no_contact" })).status).toBe(422);
    expect((await housing(p)).waiting).toHaveLength(0);
    // Neither one needs them, and neither goes near the log.
    const missed = await write(p, { contactResult: "no_contact", workMinutes: null, workMethod: null });
    const other = await write(p, { serviceId: ids.plain, workMinutes: null, workMethod: null });
    expect([missed.housing.state, other.housing.state]).toEqual([null, null]);
    expect((await housing(p)).waiting).toHaveLength(0);
  });

  it("can be on their behalf, which reaches nobody and misses nobody", async () => {
    const p = await client();
    expect((await send(p, { contactResult: "on_behalf", serviceId: ids.plain, workMinutes: null, workMethod: null })).status).toBe(422);
    expect((await send(p, { contactResult: "on_behalf", workMethod: "phone" })).status).toBe(422);
    const none = { workMinutes: null, workMethod: null, contactResult: "no_contact" };
    await write(p, { ...none, serviceDate: isoDaysAgo(9) });
    const before = await write(p, { ...none, serviceDate: isoDaysAgo(8) });
    expect(before.noContact.count).toBe(2);
    const made = await write(p, { contactResult: "on_behalf", workMethod: null, serviceDate: isoDaysAgo(7) });
    expect(made.note).toMatchObject({ workMethod: "collateral", workMinutes: 50 });
    // The run neither resets nor grows.
    expect(made.noContact.count).toBe(2);
    expect((await write(p, { ...none, serviceDate: isoDaysAgo(6) })).noContact.count).toBe(3);
    // Nor is it the last time anybody spoke to them.
    const list = ok(await chw.get("/api/participants"));
    const row = (Array.isArray(list) ? list : list.participants).find((r: any) => r.id === p.participantId);
    expect(row.lastContactDate).toBeNull();
    // A template can't start a note from it.
    expect((await admin.post("/api/admin/note-templates", { name: unique("t"), body: "x", contactResult: "on_behalf" })).status).toBe(400);
  });
});

describe("going on the log", () => {
  it("goes on under an authorization that covers it, as one entry that is the note", async () => {
    const p = await client();
    const auth = await authorized(p);
    const made = await write(p);
    expect(made.housing).toMatchObject({ state: "logged", service: "housing_transition_navigation", overAuthorized: false });
    const h = await housing(p);
    expect(h.waiting).toHaveLength(0);
    expect(live(h)).toHaveLength(1);
    expect(live(h)[0]).toMatchObject({
      noteId: made.note.id, authorizationId: auth, minutes: 50, activity: "housing_search", contactMethod: "in_person",
      note: "Viewed two units.", noteStatus: "pending_review", serviceDate: isoDaysAgo(3), authorId: chwId,
    });
    expect(h.authorizations[0].minutesLogged).toBe(50);
    const page = ok(await chw.get(`/api/notes/${made.note.id}`));
    expect(page).toMatchObject({ workMinutes: 50, workMethod: "in_person", housingAuthorizationId: auth });
  });

  it("waits with none, and an approval takes in what was written in its dates, whoever wrote it", async () => {
    const p = await client(isoDaysAgo(20));
    const early = await write(p, { serviceDate: isoDaysAgo(31), body: "Before the stay was entered here." });
    const inside = await write(p, {}, director);
    const outside = await write(p, { serviceDate: isoDaysAgo(45) });
    const wrongService = await write(p, { serviceId: ids.stable });
    const off = await write(p, { body: "Not ours." });
    ok(await chw.post(`/api/notes/${off.note.id}/housing-log/off`, { reason: "Personal errand" }));
    for (const n of [early, inside, outside, wrongService]) expect(n.housing.state).toBe("waiting");
    expect((await housing(p)).waiting).toHaveLength(5);

    const id = await requested(p);
    const res = await approve(id, isoDaysAgo(35));
    expect(res.notesLogged).toBe(2);
    const h = await housing(p);
    expect(live(h).map((s: any) => s.noteId).sort()).toEqual([early.note.id, inside.note.id].sort());
    // Each is its author's, not the person who approved it.
    expect(live(h).find((s: any) => s.noteId === inside.note.id).authorId).toBe(directorId);
    expect(h.waiting.map((n: any) => n.noteId).sort()).toEqual([outside.note.id, wrongService.note.id, off.note.id].sort());
    expect(h.waiting.find((n: any) => n.noteId === off.note.id).offReason).toBe("Personal errand");
  });

  it("leaves a denied request's work waiting", async () => {
    const p = await client();
    await write(p);
    const res = ok(await director.post(`/api/cs-authorizations/${await requested(p)}/decision`, { decision: "denied", decisionDate: isoDaysAgo(1), note: "Not eligible" }));
    expect(res.notesLogged).toBe(0);
    expect((await housing(p)).waiting).toHaveLength(1);
  });

  it("asks which when two cover the day, and takes the answer", async () => {
    const p = await client();
    await authorized(p);
    const b = await authorized(p, "housing_tenancy_sustaining");
    const asked = await send(p, { serviceId: ids.either });
    expect(asked.status).toBe(422);
    expect(asked.body.message).toContain("More than one authorization");
    // Refused whole: no note is left behind without its entry.
    expect(await db.select().from(notes).where(eq(notes.participantId, p.participantId))).toHaveLength(0);
    const made = await write(p, { serviceId: ids.either, authorizationId: b });
    expect(live(await housing(p))[0].authorizationId).toBe(b);
    // Only one that covers it, and only this client's.
    const q = await client();
    expect((await send(p, { authorizationId: await authorized(q) })).status).toBe(422);
    // Changing the words doesn't ask again, or move it.
    ok(await edit(made.note.id, { body: "Two landlords called back." }));
    expect(live(await housing(p))[0]).toMatchObject({ authorizationId: b, note: "Two landlords called back." });
  });

  it("two people approving and writing at once leave nothing behind", async () => {
    for (let i = 0; i < 4; i++) {
      const p = await client();
      const id = await requested(p);
      const results = await Promise.all([send(p), approve(id), send(p, { body: "Second." })]);
      expect(results[0].status).toBe(201);
      const h = await housing(p);
      expect(live(h)).toHaveLength(2);
      expect(h.waiting).toHaveLength(0);
    }
  });

  // The race above can go the right way by luck, so this holds an approval
  // half done while a note is written.
  it("a note written during an approval waits for it, and goes on", async () => {
    const p = await client();
    const id = await requested(p);
    let sent!: ReturnType<typeof send>;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from participants where id = ${p.participantId}::uuid for no key update`);
      await tx
        .update(csAuthorizations)
        .set({ status: "approved", authorizationNumber: unique("A"), startDate: isoDaysAgo(30), endDate: isoDaysAgo(-30), decisionDate: isoDaysAgo(1), decidedById: directorId })
        .where(eq(csAuthorizations.id, id));
      sent = send(p);
      await new Promise((r) => setTimeout(r, 300));
    });
    expect((await sent).body.housing.state).toBe("logged");
    expect((await housing(p)).waiting).toHaveLength(0);
  });

  it("closes the old form once a service counts, and not before", async () => {
    const p = await client();
    const authorizationId = await authorized(p);
    const old = { authorizationId, serviceDate: isoDaysAgo(3), minutes: 30, activity: "housing_search", contactMethod: "phone", note: "Called." };
    expect((await housing(p)).logsAsNotes).toBe(true);
    expect((await chw.post(`/api/participants/${p.participantId}/housing-services`, old)).status).toBe(409);
    const were = await db.select().from(configListItems).where(sql`housing_services is not null`);
    await db.update(configListItems).set({ housingServices: null, housingActivity: null });
    try {
      expect((await housing(p)).logsAsNotes).toBe(false);
      ok(await chw.post(`/api/participants/${p.participantId}/housing-services`, old), 201);
    } finally {
      for (const w of were) await db.update(configListItems).set({ housingServices: w.housingServices, housingActivity: w.housingActivity }).where(eq(configListItems.id, w.id));
    }
    // Hand-logged work reads as it always did.
    expect(live(await housing(p))[0]).toMatchObject({ note: "Called.", noteId: null, noteStatus: null });
  });
});

describe("changing the note", () => {
  it("carries to the entry, moves it, and takes it off", async () => {
    const p = await client();
    const nav = await authorized(p, "housing_transition_navigation", isoDaysAgo(35), isoDaysAgo(2));
    const made = await write(p);
    const id = made.note.id;
    ok(await edit(id, { workMinutes: 65, workMethod: "phone", serviceDate: isoDaysAgo(4) }));
    expect(live(await housing(p))).toMatchObject([{ minutes: 65, contactMethod: "phone", serviceDate: isoDaysAgo(4), authorizationId: nav }]);
    // Past its last day: back to waiting.
    expect(ok(await edit(id, { serviceDate: isoDaysAgo(1) })).housing.state).toBe("waiting");
    let h = await housing(p);
    expect([live(h).length, h.waiting.length]).toEqual([0, 1]);
    ok(await edit(id, { serviceDate: isoDaysAgo(3) }));
    expect(live(await housing(p))).toHaveLength(1);
    // Another service, under another authorization.
    const ten = await authorized(p, "housing_tenancy_sustaining");
    ok(await edit(id, { serviceId: ids.stable }));
    expect(live(await housing(p))).toMatchObject([{ authorizationId: ten, activity: "tenancy_education" }]);
    // Not reached after all: no minutes, and off the log.
    const missed = ok(await edit(id, { contactResult: "no_contact" }));
    expect(missed.workMinutes).toBeNull();
    h = await housing(p);
    expect([live(h).length, h.waiting.length]).toEqual([0, 0]);
    // Every earlier entry is still there, void.
    expect(h.services.length).toBeGreaterThan(1);
    // Reached again: it has to say how long.
    expect((await edit(id, { contactResult: "contacted" })).status).toBe(422);
    ok(await edit(id, { contactResult: "contacted", workMinutes: 20, workMethod: "video" }));
    // A service that isn't housing work, left sending minutes, is told so.
    expect((await edit(id, { serviceId: ids.plain, workMinutes: 20, workMethod: "video" })).status).toBe(422);
    expect(ok(await edit(id, { serviceId: ids.plain })).workMinutes).toBeNull();
  }, 30_000);

  it("keeps what it said before, and a note from before minutes isn't asked for them", async () => {
    const p = await client();
    await authorized(p);
    const [old] = await db
      .insert(notes)
      .values({ participantId: p.participantId, episodeId: p.episodeId, authorId: chwId, contactResult: "contacted", body: "Tpyo", serviceId: ids.search, templateId, serviceDate: isoDaysAgo(5) })
      .returning();
    ok(await edit(old!.id, { body: "Typo", workMinutes: null, workMethod: null }));
    expect(live(await housing(p))).toHaveLength(0);
    // It can be given them, and then it's on the log.
    ok(await edit(old!.id, { workMinutes: 25, workMethod: "phone" }));
    expect(live(await housing(p))).toHaveLength(1);
    // After that they're not taken away by accident.
    expect((await edit(old!.id, { workMinutes: null })).status).toBe(422);
    ok(await edit(old!.id, { workMinutes: 45 }));
    const versions = ok(await chw.get(`/api/notes/${old!.id}`)).earlierVersions;
    expect(versions[0]).toMatchObject({ workMinutes: 25, workMethod: "phone" });
  });

  it("leaves work already logged as it was when the setting changes", async () => {
    const p = await client();
    await authorized(p);
    const label = unique("Temp ");
    const link = { services: ["housing_transition_navigation"], activity: "housing_search" };
    const sub = ok(await admin.post("/api/admin/config/lists/note_services/items", { label, parentId: ids.housing, housingWork: link }), 201).id;
    const made = await write(p, { serviceId: sub });
    const later = await write(p, { serviceId: sub, serviceDate: isoDaysAgo(50) });
    ok(await admin.patch(`/api/admin/config/items/${sub}`, { housingWork: null }));
    let h = await housing(p);
    expect([live(h).length, h.waiting.length]).toEqual([1, 0]);
    // The note's own changes still reach it.
    ok(await edit(made.note.id, { workMinutes: 30 }));
    expect(live(await housing(p))).toMatchObject([{ minutes: 30, activity: "housing_search" }]);
    // Marked again: what was left waiting has somewhere to go.
    await approve(await requested(p), isoDaysAgo(55), isoDaysAgo(45));
    ok(await admin.patch(`/api/admin/config/items/${sub}`, { housingWork: { ...link, activity: "application_assistance" } }));
    h = await housing(p);
    expect(live(h).find((s: any) => s.noteId === later.note.id)).toMatchObject({ activity: "application_assistance" });
    expect(live(h).find((s: any) => s.noteId === made.note.id)).toMatchObject({ activity: "housing_search" });
  });
});

describe("taking work off the log", () => {
  it("needs a reason and the record, sticks through an approval, and can be undone", async () => {
    const p = await client();
    const auth = await authorized(p);
    const made = await write(p);
    const url = `/api/notes/${made.note.id}/housing-log`;
    expect((await chw.post(`${url}/off`, {})).status).toBe(400);
    const far = await otherChw.post(`${url}/off`, { reason: "x" });
    const none = await otherChw.post(`/api/notes/00000000-0000-4000-8000-000000000000/housing-log/off`, { reason: "x" });
    expect([far.status, far.body]).toEqual([404, none.body]);
    expect((await billing.post(`${url}/off`, { reason: "x" })).status).toBe(403);
    expect((await chw.post(`${url}/on`)).status).toBe(409);

    // From the entry itself, as voiding always was.
    const entry = live(await housing(p))[0].id;
    ok(await chw.post(`/api/housing-services/${entry}/void`, { reason: "Not housing work" }));
    expect((await chw.post(`${url}/off`, { reason: "again" })).status).toBe(409);
    let h = await housing(p);
    expect(h.waiting).toMatchObject([{ noteId: made.note.id, offReason: "Not housing work" }]);
    await approve(await requested(p));
    ok(await edit(made.note.id, { workMinutes: 55 }));
    expect(live(await housing(p))).toHaveLength(0);

    expect((await otherChw.post(`${url}/on`)).status).toBe(404);
    ok(await chw.post(`${url}/on`));
    h = await housing(p);
    expect(live(h)).toMatchObject([{ noteId: made.note.id, minutes: 55 }]);
    expect(h.waiting).toHaveLength(0);
    expect(auth).toBeTruthy();
  });
});

describe("ending or voiding the authorization", () => {
  it("sends its unbilled notes to another that covers them, or back to waiting", async () => {
    const p = await client();
    const a = await authorized(p);
    const early = await write(p, { serviceDate: isoDaysAgo(10) });
    const late = await write(p, { serviceDate: isoDaysAgo(3) });
    ok(await director.post(`/api/cs-authorizations/${a}/end`, { endedDate: isoDaysAgo(5), reason: "Moved plans" }));
    let h = await housing(p);
    expect(live(h).map((s: any) => s.noteId)).toEqual([early.note.id]);
    expect(h.waiting.map((n: any) => n.noteId)).toEqual([late.note.id]);
    expect(h.services.find((s: any) => s.noteId === late.note.id).voidReason).toContain("ended");
    const b = await authorized(p);
    ok(await director.post(`/api/cs-authorizations/${a}/void`, { reason: "Entered twice" }));
    h = await housing(p);
    expect(live(h).map((s: any) => s.authorizationId)).toEqual([b, b]);
  });

  it("is refused while any of it is billed", async () => {
    const p = await client();
    const a = await authorized(p);
    await write(p);
    await bill(live(await housing(p))[0].id, "Per diem");
    const v = await director.post(`/api/cs-authorizations/${a}/void`, { reason: "x" });
    expect([v.status, v.body.message]).toEqual([409, expect.stringContaining("billed")]);
    expect((await director.post(`/api/cs-authorizations/${a}/end`, { endedDate: isoDaysAgo(5), reason: "x" })).status).toBe(409);
    expect(live(await housing(p))).toHaveLength(1);
  });
});

describe("billing it", () => {
  it("goes on an invoice only once its note is approved, and holds what the plan was told", async () => {
    const p = await client();
    await authorized(p, "housing_tenancy_sustaining");
    const made = await write(p, { ...tenancy, serviceDate: isoDaysAgo(12) });
    const entry = live(await housing(p))[0].id;
    const line = await bill(entry);
    expect(line).toMatchObject({ state: "awaiting_note", noteId: made.note.id, unitCount: "3.00" });
    const before = ok(await billing.post("/api/billing/invoices/preview", invoice()));
    expect(before).toMatchObject({ encounterCount: 0, awaitingNoteApproval: 1 });
    expect((await billing.post("/api/billing/invoices", invoice())).status).toBe(422);

    await signOff(made.note.id);
    expect((await linesOf(p))[0].state).toBe("ready");
    expect(ok(await billing.post("/api/billing/invoices/preview", invoice()))).toMatchObject({ encounterCount: 1, awaitingNoteApproval: 0 });
    ok(await billing.post("/api/billing/invoices", invoice()), 201);

    for (const change of [{ workMinutes: 60 }, { serviceDate: isoDaysAgo(4) }, { contactResult: "no_contact" }, { serviceId: ids.plain, workMinutes: null, workMethod: null }]) {
      const r = await edit(made.note.id, change);
      expect([r.status, r.body.message], JSON.stringify(change)).toEqual([409, expect.stringContaining("invoice")]);
    }
    expect((await chw.post(`/api/notes/${made.note.id}/housing-log/off`, { reason: "x" })).status).toBe(409);
    // What it says can still be put right.
    ok(await edit(made.note.id, { body: "Viewed three units." }));
    expect(live(await housing(p))[0]).toMatchObject({ minutes: 50, note: "Viewed three units." });
  });

  it("counts again when the note changes before it's invoiced, and is voided when it no longer bills", async () => {
    const p = await client();
    await authorized(p, "housing_tenancy_sustaining");
    const made = await write(p, tenancy);
    await bill(live(await housing(p))[0].id);
    const longer = ok(await edit(made.note.id, { workMinutes: 65 }));
    expect(longer.billingVoided).toBe(false);
    expect((await linesOf(p))[0]).toMatchObject({ unitCount: "4.00", unitCost: "20.00", chargeAmount: "80.00" });
    const brief = ok(await edit(made.note.id, { workMinutes: 5 }));
    expect(brief.billingVoided).toBe(true);
    expect((await linesOf(p)).map((l) => l.state)).toEqual(["voided"]);
    // Still on the log: the visit happened.
    expect(live(await housing(p))).toMatchObject([{ minutes: 5 }]);
    ok(await edit(made.note.id, { workMinutes: 40 }));
    await bill(live(await housing(p))[0].id);
    expect(ok(await edit(made.note.id, { contactResult: "no_contact" })).billingVoided).toBe(true);
    expect((await linesOf(p)).every((l) => l.state === "voided")).toBe(true);
  });

  it("voids a line moved to another service's authorization, whose codes aren't its own", async () => {
    const p = await client();
    await authorized(p, "housing_tenancy_sustaining");
    const nav = await authorized(p);
    const made = await write(p, tenancy);
    await bill(live(await housing(p))[0].id);
    expect(ok(await edit(made.note.id, { serviceId: ids.search })).billingVoided).toBe(true);
    expect(live(await housing(p))).toMatchObject([{ authorizationId: nav }]);
  });

  it("voids a day's line moved onto a day already billed", async () => {
    const p = await client();
    await authorized(p, "housing_tenancy_sustaining");
    await write(p, { ...tenancy, serviceDate: isoDaysAgo(6) });
    const second = await write(p, { ...tenancy, serviceDate: isoDaysAgo(7) });
    for (const s of live(await housing(p))) await bill(s.id, "Per diem");
    expect(ok(await edit(second.note.id, { serviceDate: isoDaysAgo(6) })).billingVoided).toBe(true);
    expect((await linesOf(p)).filter((l) => l.state !== "voided")).toHaveLength(1);
  });

  it("is billed once: as housing work or as ECM", async () => {
    const p = await client();
    await authorized(p, "housing_tenancy_sustaining");
    ok(await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId, enrollmentDate: isoDaysAgo(50) }), 201);
    const ecm = { eventType: "core_service", modality: "in_person", placeOfService: "12", homelessnessIndicator: false, unitCount: "1", diagnosisCodes: ["Z59.01"] };
    const asEcm = (id: string) => chw.post(`/api/notes/${id}/billing`, ecm);
    const a = await write(p, tenancy);
    const entry = live(await housing(p))[0].id;
    await bill(entry);
    const refused = await asEcm(a.note.id);
    expect([refused.status, refused.body.message]).toEqual([409, expect.stringContaining("housing work")]);

    const b = await write(p, { ...tenancy, serviceDate: isoDaysAgo(5) });
    ok(await asEcm(b.note.id), 201);
    const other = live(await housing(p)).find((s: any) => s.noteId === b.note.id).id;
    const code = (await codes(other))[0]!;
    const no = await chw.post(`/api/housing-services/${other}/billing`, { hcpcsCodeId: code.id, placeOfService: "12", diagnosisCodes: ["Z59.01"], unitCost: "20.00" });
    expect([no.status, no.body.message]).toEqual([409, expect.stringContaining("ECM")]);

    // On their behalf is never ECM, before or after it was billed as it.
    const c = await write(p, { ...tenancy, contactResult: "on_behalf", workMethod: null, serviceDate: isoDaysAgo(6) });
    expect((await asEcm(c.note.id)).status).toBe(422);
    expect(ok(await chw.get(`/api/notes/${c.note.id}/billing`)).codes).toEqual([]);
    expect(ok(await edit(b.note.id, { contactResult: "on_behalf" })).billingVoided).toBe(true);
  });
});

describe("beside the plan's audit (first outreach and the compliance report)", () => {
  // A plan's referral linked to them the day it came in.
  async function referred(p: P, receivedDate: string) {
    const r = ok(
      await director.post("/api/incoming-referrals", {
        receivedDate, receivedTime: "00:00", sourceType: "health_plan", firstName: unique("R"), lastName: unique("I"), reason: "ECM",
      }),
      201,
    );
    ok(await director.post(`/api/incoming-referrals/${r.id}/link`, { participantId: p.participantId }));
    return r.id as string;
  }
  const check = async (p: P, no: number) => ok(await chw.get(`/api/participants/${p.participantId}/compliance`)).clients[0].checks[no];

  it("work on their behalf is neither first outreach nor an attempt at it; a visit is both", async () => {
    const p = await client();
    const referralId = await referred(p, isoDaysAgo(40));
    const outreach = async () => ok(await chw.get(`/api/participants/${p.participantId}`)).referralsIn.find((r: any) => r.id === referralId).outreach;
    const none = await outreach();
    const unreported = await check(p, 5);
    expect(none.firstAt).toBeNull();
    expect(unreported.result).toBe("not_met");

    await write(p, { contactResult: "on_behalf", workMethod: null, serviceDate: isoDaysAgo(39) });
    expect(await outreach()).toEqual(none);
    expect(await check(p, 5)).toEqual(unreported);

    const { note } = await write(p, { serviceDate: isoDaysAgo(38) });
    expect(await outreach()).toMatchObject({ firstNoteId: note.id });
    expect((await check(p, 5)).result).not.toBe("not_met");
  });

  it("says how once, and that answers for the contact too", async () => {
    const p = await client();
    const coached = { time: "10:00", method: "mail", activities: ["health_coaching"], attendees: null };
    const { note } = await write(p, { workMethod: "video", contactDetails: coached });
    expect(note.contactDetails).toEqual({ ...coached, method: null });
    const contractFor = ok(await billing.post("/api/billing/contracts", { name: unique("ECM "), payer: "kaiser", invoicePayerName: "K" }), 201).id;
    ok(await director.post(`/api/participants/${p.participantId}/ecm-enrollments`, { contractId: contractFor, enrollmentDate: isoDaysAgo(30) }), 201);
    expect((await check(p, 29)).result).toBe("met");
    // Any other note still says it itself.
    expect((await send(p, { serviceId: ids.plain, workMinutes: null, workMethod: null, contactDetails: { ...coached, method: null } })).status).toBe(422);
    const other = await write(p, { serviceId: ids.plain, workMinutes: null, workMethod: null, contactDetails: { ...coached, method: "phone" } });
    expect(other.note.contactDetails.method).toBe("phone");
  });
});

describe("the database", () => {
  const p0 = async () => {
    const p = await client();
    await authorized(p);
    const { note } = await write(p);
    return { p, note };
  };
  it("refuses an entry that disagrees with its note, a second one, and one with two texts", async () => {
    const { note } = await p0();
    const [entry] = await db.select().from(housingServices).where(eq(housingServices.noteId, note.id));
    await expect(db.update(housingServices).set({ minutes: 9 }).where(eq(housingServices.id, entry!.id))).rejects.toThrow();
    await expect(db.update(notes).set({ workMinutes: 9 }).where(eq(notes.id, note.id))).rejects.toThrow();
    const { id: _i, createdAt: _c, ...copy } = entry!;
    await expect(db.insert(housingServices).values(copy)).rejects.toThrow();
    await expect(db.update(housingServices).set({ note: "also" }).where(eq(housingServices.id, entry!.id))).rejects.toThrow();
  });
  it("refuses minutes with no method, on a missed contact, or on their behalf by phone", async () => {
    // Waiting, not logged, so it's the note's own check that refuses.
    const { note } = await write(await client());
    const set = (v: Partial<typeof notes.$inferInsert>) => db.update(notes).set(v).where(eq(notes.id, note.id));
    await expect(set({ workMethod: null })).rejects.toThrow();
    await expect(set({ contactResult: "no_contact" })).rejects.toThrow();
    await expect(set({ contactResult: "on_behalf" })).rejects.toThrow();
    await expect(set({ housingOffAt: new Date() })).rejects.toThrow();
    expect(await db.select().from(participants).limit(1)).toHaveLength(1);
  });
});
