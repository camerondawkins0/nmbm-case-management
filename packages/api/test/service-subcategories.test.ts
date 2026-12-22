import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, configListItems } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique } from "./support/fixtures.js";

// Subcategories under a note service (migration 0049): kept in Settings,
// chosen on a note, and broken down by in reports.

let app: FastifyInstance;
let db: Db;
let admin: Client;
let adminId: string;
let chw: Client;
let chwId: string;
let director: Client;
let directorId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const a = await staff(db, "system_administrator");
  adminId = a.id;
  admin = await signIn(app, a.email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
});
afterAll(async () => app?.close());

type Item = { id: string; label: string; parentId: string | null; retiredAt: string | null; notesUsing: number; templatesUsing: number };
const ITEMS = "/api/admin/config/lists/note_services/items";
const ORDER = "/api/admin/config/lists/note_services/order";
const make = async (label: string, parentId?: string) => {
  const res = await admin.post(ITEMS, { label, ...(parentId ? { parentId } : {}) });
  expect(res.status).toBe(201);
  return res.body as Item;
};
const service = () => make(unique("Service "));
const patch = (id: string, body: Record<string, unknown>) => admin.patch(`/api/admin/config/items/${id}`, body);
const retire = (id: string) => admin.post(`/api/admin/config/items/${id}/retire`);
const restore = (id: string) => admin.post(`/api/admin/config/items/${id}/restore`);
const offered = async () => (await chw.get("/api/config/lists")).body.note_services as Item[];
const offeredUnder = async (id: string) => (await offered()).filter((i) => i.parentId === id).map((i) => i.id);
const kept = async (id: string) => ((await admin.get("/api/admin/config")).body.lists.note_services.items as Item[]).find((i) => i.id === id)!;
const note = async (serviceId: string) => {
  const ids = await admit(db, { workerId: chwId, actorId: directorId });
  return { ...ids, res: await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Home visit.", serviceId }) };
};
const trail = async (entityId: string, action: string) =>
  (await db.select().from(auditLog).where(and(eq(auditLog.entityId, entityId), eq(auditLog.action, action)))).map((r) => r.detail);

describe("keeping subcategories", () => {
  it("adds one under a service, and lets the same name sit under another but not twice under one", async () => {
    const [housing, benefits] = [await service(), await service()];
    const other = await make("Other", housing.id);
    expect(other.parentId).toBe(housing.id);
    await make("Other", benefits.id);
    const again = await admin.post(ITEMS, { label: "OTHER", parentId: housing.id });
    expect(again.status).toBe(409);
    expect(again.body.message).toBe(`There's already a subcategory called "OTHER" under "${housing.label}"`);
    expect(await offeredUnder(housing.id)).toEqual([other.id]);
    expect(await trail(other.id, "config.item_added")).toEqual([`Note services: "Other" under "${housing.label}"`]);
  });

  it("still refuses two services of the same name", async () => {
    const s = await service();
    expect((await admin.post(ITEMS, { label: s.label.toUpperCase() })).status).toBe(409);
  });

  it("goes one level deep, under a current note service only", async () => {
    const s = await service();
    const sub = await make("Search", s.id);
    expect((await admin.post(ITEMS, { label: "Deeper", parentId: sub.id })).status).toBe(422);
    const partner = (await admin.post("/api/admin/config/lists/referral_services/items", { label: unique("Food ") })).body as Item;
    expect((await admin.post(ITEMS, { label: "X", parentId: partner.id })).status).toBe(422);
    expect((await admin.post(ITEMS, { label: "X", parentId: "00000000-0000-4000-8000-000000000000" })).status).toBe(422);
    const onAnother = await admin.post("/api/admin/config/lists/referral_services/items", { label: unique("F "), parentId: partner.id });
    expect(onAnother.status).toBe(422);
    expect(onAnother.body.message).toBe("Only a note service can have subcategories");
    const gone = await service();
    await retire(gone.id);
    expect((await admin.post(ITEMS, { label: "X", parentId: gone.id })).body.message).toBe(`"${gone.label}" is retired. Bring it back first.`);
  });

  it("is ordered within its service, apart from the services and from other services' subcategories", async () => {
    const [a, b] = [await service(), await service()];
    const [a1, a2, b1] = [await make("One", a.id), await make("Two", a.id), await make("One", b.id)];
    expect((await admin.put(ORDER, { ids: [a2.id, a1.id], parentId: a.id })).status).toBe(200);
    expect(await offeredUnder(a.id)).toEqual([a2.id, a1.id]);
    expect((await admin.put(ORDER, { ids: [a1.id, b1.id], parentId: a.id })).status).toBe(422);
    expect((await admin.put(ORDER, { ids: [a1.id], parentId: a.id })).status).toBe(422);
    // The services' own order takes no subcategories, and doesn't ask for them.
    const top = (await offered()).filter((i) => !i.parentId).map((i) => i.id);
    expect((await admin.put(ORDER, { ids: [...top].reverse() })).status).toBe(200);
    expect((await offered()).filter((i) => !i.parentId).map((i) => i.id)).toEqual([...top].reverse());
    expect((await admin.put(ORDER, { ids: [...top, a1.id] })).status).toBe(422);
  });

  it("moves an existing service under another and back out, notes with it, and says so in the trail", async () => {
    const [housing, search] = [await service(), await service()];
    const { participantId } = await note(search.id);
    expect((await patch(search.id, { parentId: housing.id })).status).toBe(200);
    expect(await offeredUnder(housing.id)).toEqual([search.id]);
    expect((await chw.get(`/api/participants/${participantId}`)).body.notes[0].serviceName).toBe(`${housing.label}: ${search.label}`);
    // Renaming alone leaves it where it is.
    expect((await patch(search.id, { description: "Finding a place" })).body.parentId).toBe(housing.id);
    expect((await patch(search.id, { parentId: null })).body.parentId).toBeNull();
    expect(await trail(search.id, "config.item_changed")).toEqual(
      expect.arrayContaining([
        `Note services: moved "${search.label}" to under "${housing.label}"`,
        `Note services: moved "${search.label}" from under "${housing.label}" to a service of its own`,
      ]),
    );
  });

  it("won't move a service that has subcategories, even retired ones, or put one under itself", async () => {
    const [a, b] = [await service(), await service()];
    const sub = await make("Search", a.id);
    await retire(sub.id);
    const refused = await patch(a.id, { parentId: b.id });
    expect(refused.status).toBe(422);
    expect(refused.body.message).toBe(`"${a.label}" has subcategories of its own, so it can't go under another service`);
    expect((await patch(b.id, { parentId: b.id })).status).toBe(422);
  });

  it("is held to one level, one list and note services by the database too", async () => {
    const [a, b] = [await service(), await service()];
    const sub = await make("Search", a.id);
    const row = (over: Record<string, unknown>) =>
      db.insert(configListItems).values({ listKey: "note_services", label: unique("Raw "), createdById: adminId, ...over } as typeof configListItems.$inferInsert);
    await expect(row({ parentId: sub.id })).rejects.toThrow(/goes under a service/);
    await expect(row({ parentId: a.id, listKey: "referral_services" })).rejects.toThrow();
    const partner = (await admin.post("/api/admin/config/lists/referral_services/items", { label: unique("Food ") })).body as Item;
    await expect(row({ parentId: partner.id })).rejects.toThrow(/goes under a service/);
    await expect(db.update(configListItems).set({ parentId: b.id }).where(eq(configListItems.id, a.id))).rejects.toThrow(/cannot go under another/);
  });
});

describe("retiring", () => {
  it("takes a service's subcategories off the form with it, refuses them on notes and templates, and brings them back", async () => {
    const s = await service();
    const [sub, dropped] = [await make("Search", s.id), await make("Old", s.id)];
    const t = (await admin.post("/api/admin/note-templates", { name: unique("T "), body: "x", serviceId: sub.id })).body as { id: string };
    const template = async () =>
      ((await chw.get("/api/note-templates")).body as { id: string; serviceName: string; serviceRetired: boolean }[]).find((x) => x.id === t.id)!;
    expect(await template()).toMatchObject({ serviceName: `${s.label}: Search`, serviceRetired: false });
    await retire(dropped.id);
    await retire(s.id);
    expect(await offeredUnder(s.id)).toEqual([]);
    const refused = (await note(sub.id)).res;
    expect(refused.status).toBe(422);
    expect(refused.body.message).toBe("That service has been retired. Choose another.");
    expect((await template()).serviceRetired).toBe(true);
    const early = await restore(dropped.id);
    expect(early.status).toBe(409);
    expect(early.body.message).toBe(`"${s.label}" is retired. Bring it back first.`);
    // Back with its service, but not the one retired on its own.
    expect((await restore(s.id)).status).toBe(200);
    expect(await offeredUnder(s.id)).toEqual([sub.id]);
    expect((await restore(dropped.id)).status).toBe(200);
    expect(await trail(dropped.id, "config.item_retired")).toEqual([`Note services: "Old" under "${s.label}"`]);
  });

  it("keeps a retired subcategory on the notes that have it, and refuses it on new ones", async () => {
    const s = await service();
    const sub = await make("Search", s.id);
    const { participantId } = await note(sub.id);
    await retire(sub.id);
    expect((await chw.get(`/api/participants/${participantId}`)).body.notes[0].serviceName).toBe(`${s.label}: Search`);
    expect((await note(sub.id)).res.status).toBe(422);
    expect((await note(s.id)).res.status).toBe(201);
  });

  it("counts a service's notes and templates with its subcategories'", async () => {
    const s = await service();
    const sub = await make("Search", s.id);
    await note(s.id);
    await note(sub.id);
    await admin.post("/api/admin/note-templates", { name: unique("T "), body: "x", serviceId: sub.id });
    expect(await kept(s.id)).toMatchObject({ notesUsing: 2, templatesUsing: 1 });
    expect(await kept(sub.id)).toMatchObject({ notesUsing: 1, templatesUsing: 1 });
  });
});

describe("on a note and in reports", () => {
  it("reads with its service on the note's page and in the review queue", async () => {
    const s = await service();
    const sub = await make("Search", s.id);
    const { res } = await note(sub.id);
    expect(res.status).toBe(201);
    const id = res.body.note.id as string;
    expect((await chw.get(`/api/notes/${id}`)).body.serviceName).toBe(`${s.label}: Search`);
    const reviewer = await signIn(app, (await staffWith(db, ["notes.approve", "participants.read.all"])).email);
    const queue = (await reviewer.get("/api/notes/awaiting-review")).body as { id: string; serviceName: string }[];
    expect(queue.find((n) => n.id === id)?.serviceName).toBe(`${s.label}: Search`);
  });

  it("counts by service with every subcategory in it, and breaks down by subcategory", async () => {
    const s = await service();
    const [search, forms] = [await make("Search", s.id), await make("Forms", s.id)];
    for (const id of [search.id, search.id, forms.id, s.id]) expect((await note(id)).res.status).toBe(201);
    const run = async (body: Record<string, unknown>) => {
      const res = await director.post("/api/reports/run", { subject: "contacts", filters: [{ column: "service", op: "eq", value: s.label }], ...body });
      expect(res.status).toBe(200);
      return res.body.rows as Record<string, unknown>[];
    };
    const total = await run({ groupBy: ["service"] });
    expect(total).toHaveLength(1);
    expect(total[0]).toMatchObject({ service: s.label, count: 4 });
    const broken = await run({ groupBy: ["service", "service_subcategory"] });
    expect(Object.fromEntries(broken.map((r) => [String(r.service_subcategory), r.count]))).toEqual({ Search: 2, Forms: 1, null: 1 });
    const listed = await run({ columns: ["service", "service_subcategory"] });
    expect(listed).toHaveLength(4);
    expect(new Set(listed.map((r) => r.service))).toEqual(new Set([s.label]));
  });
});
