import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique } from "./support/fixtures.js";

let app: FastifyInstance;
let db: Db;
let admin: Client;
let chw: Client;
let chwId: string;
let directorId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  directorId = (await staff(db, "clinical_director")).id;
});
afterAll(async () => app?.close());

type Item = { id: string; label: string; listKey: string; retiredAt: string | null; consentType: string | null };
const add = (list: string, body: Record<string, unknown>, as: Client = admin) => as.post(`/api/admin/config/lists/${list}/items`, body);
const service = async (label = unique("Service ")) => {
  const res = await add("note_services", { label });
  expect(res.status).toBe(201);
  return res.body as Item;
};
// Subcategories left out: they have their own order (service-subcategories.test.ts).
const active = async (list: string, as: Client = chw) =>
  ((await as.get("/api/config/lists")).body[list] as (Item & { parentId: string | null })[]).filter((i) => !i.parentId);
const note = async (serviceId?: string | null) => {
  const ids = await admit(db, { workerId: chwId, actorId: directorId });
  const res = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Home visit.", ...(serviceId !== undefined ? { serviceId } : {}) });
  return { ...ids, res };
};
const auditFor = async (entityId: string, action: string) =>
  db.select().from(auditLog).where(and(eq(auditLog.entityId, entityId), eq(auditLog.action, action)));

describe("who keeps the lists, and who reads them", () => {
  it("lets the administrator change lists and nobody else", async () => {
    expect((await add("note_services", { label: unique("S ") }, chw)).status).toBe(403);
    expect((await chw.get("/api/admin/config")).status).toBe(403);
    expect((await chw.post("/api/admin/note-templates", { name: "T", body: "x" })).status).toBe(403);
    expect((await admin.get("/api/admin/config")).status).toBe(200);
  });

  it("lets anyone who fills in a form that uses a list read it, and nobody else", async () => {
    expect((await chw.get("/api/config/lists")).status).toBe(200);
    expect((await chw.get("/api/note-templates")).status).toBe(200);
    const reader = await signIn(app, (await staffWith(db, ["participants.read.own"])).email);
    expect((await reader.get("/api/config/lists")).status).toBe(403);
    expect((await reader.get("/api/note-templates")).status).toBe(403);
  });
});

describe("adding, renaming, ordering", () => {
  it("adds an item to the bottom of its list, and refuses the same name twice in any case", async () => {
    // Put the list in an order first: with every item still at its starting
    // place, the time each was added would put a new one last regardless.
    await service();
    await service();
    const ordered = (await active("note_services")).map((i) => i.id).reverse();
    expect((await admin.put("/api/admin/config/lists/note_services/order", { ids: ordered })).status).toBe(200);
    const label = unique("Care coordination ");
    const item = await service(label);
    expect((await active("note_services")).map((i) => i.id)).toEqual([...ordered, item.id]);
    const again = await add("note_services", { label: label.toUpperCase() });
    expect(again.status).toBe(409);
    expect(again.body.message).toBe(`There's already a service called "${label.toUpperCase()}" in note services`);
    // Another list can use the same name.
    expect((await add("referral_services", { label })).status).toBe(201);
    expect((await auditFor(item.id, "config.item_added")).length).toBe(1);
  });

  it("refuses a list that doesn't exist and an item with no name", async () => {
    expect((await add("payers", { label: "Kaiser" })).status).toBe(404);
    expect((await add("note_services", { label: "   " })).status).toBe(400);
  });

  it("makes a consent form say which kind of consent it is, and nothing else", async () => {
    const bare = await add("consent_forms", { label: unique("Release ") });
    expect(bare.status).toBe(422);
    expect(bare.body.message).toBe("Say which kind of consent this form is");
    const wrong = await add("note_services", { label: unique("S "), consentType: "release_of_information" });
    expect(wrong.status).toBe(422);
    const form = await add("consent_forms", { label: unique("Release "), consentType: "release_of_information" });
    expect(form.status).toBe(201);
    expect(form.body.consentType).toBe("release_of_information");
  });

  it("renames a service on every note that has it, and keeps the old name in the trail", async () => {
    const item = await service();
    const { participantId, res } = await note(item.id);
    expect(res.status).toBe(201);
    const renamed = unique("Renamed ");
    expect((await admin.patch(`/api/admin/config/items/${item.id}`, { label: renamed })).status).toBe(200);
    const record = (await chw.get(`/api/participants/${participantId}`)).body;
    expect(record.notes[0].serviceName).toBe(renamed);
    const [trail] = await auditFor(item.id, "config.item_changed");
    expect(trail.detail).toBe(`Note services: renamed "${item.label}" to "${renamed}"`);
  });

  it("takes a new order only as every active item, each once", async () => {
    await service();
    await service();
    const ids = (await active("note_services")).map((i) => i.id);
    const reversed = [...ids].reverse();
    expect((await admin.put("/api/admin/config/lists/note_services/order", { ids: reversed.slice(1) })).status).toBe(422);
    expect((await admin.put("/api/admin/config/lists/note_services/order", { ids: [...reversed.slice(1), reversed[1]] })).status).toBe(422);
    expect((await admin.put("/api/admin/config/lists/note_services/order", { ids: reversed })).status).toBe(200);
    expect((await active("note_services")).map((i) => i.id)).toEqual(reversed);
  });
});

describe("retiring, never deleting", () => {
  it("takes a retired service off the form, keeps it on the notes that have it, and refuses it on new ones", async () => {
    const item = await service();
    const { participantId } = await note(item.id);
    expect((await admin.post(`/api/admin/config/items/${item.id}/retire`)).status).toBe(200);
    expect((await active("note_services")).map((i) => i.id)).not.toContain(item.id);
    expect((await chw.get(`/api/participants/${participantId}`)).body.notes[0].serviceName).toBe(item.label);

    const refused = (await note(item.id)).res;
    expect(refused.status).toBe(422);
    expect(refused.body.message).toBe("That service has been retired. Choose another.");
    expect((await admin.post(`/api/admin/config/items/${item.id}/retire`)).status).toBe(409);
    // Still there for the administrator, marked retired.
    const all = (await admin.get("/api/admin/config")).body.lists.note_services.items as (Item & { notesUsing: number })[];
    expect(all.find((i) => i.id === item.id)).toMatchObject({ notesUsing: 1 });
    expect(all.find((i) => i.id === item.id)?.retiredAt).not.toBeNull();
  });

  it("restores a retired item unless its name has been taken meanwhile", async () => {
    const item = await service();
    await admin.post(`/api/admin/config/items/${item.id}/retire`);
    const twin = await add("note_services", { label: item.label });
    expect(twin.status).toBe(201);
    const clash = await admin.post(`/api/admin/config/items/${item.id}/restore`);
    expect(clash.status).toBe(409);
    await admin.post(`/api/admin/config/items/${twin.body.id}/retire`);
    expect((await admin.post(`/api/admin/config/items/${item.id}/restore`)).status).toBe(200);
    expect((await active("note_services")).map((i) => i.id)).toContain(item.id);
    expect((await admin.patch(`/api/admin/config/items/${twin.body.id}`, { label: unique("X ") })).status).toBe(409);
  });
});

describe("a note's service", () => {
  it("is optional, and when given must be one of the note services", async () => {
    expect((await note()).res.status).toBe(201);
    expect((await note(null)).res.status).toBe(201);
    const referral = (await add("referral_services", { label: unique("Housing ") })).body as Item;
    const wrongList = (await note(referral.id)).res;
    expect(wrongList.status).toBe(422);
    expect(wrongList.body.message).toBe("Choose one of the note services");
    expect((await note("00000000-0000-4000-8000-000000000000")).res.status).toBe(422);
  });

  it("is shown with the note in the review queue", async () => {
    const item = await service();
    const { res } = await note(item.id);
    const reviewer = await signIn(app, (await staffWith(db, ["notes.approve", "participants.read.all"])).email);
    const queued = ((await reviewer.get("/api/notes/awaiting-review")).body as { id: string; serviceName: string | null }[]).find(
      (n) => n.id === res.body.note.id,
    );
    expect(queued?.serviceName).toBe(item.label);
  });
});

describe("note templates", () => {
  it("are offered to note writers in order, with their service", async () => {
    const item = await service();
    const name = unique("Home visit ");
    const created = await admin.post("/api/admin/note-templates", { name, body: "Visited at home. Discussed: ", serviceId: item.id, contactResult: "contacted" });
    expect(created.status).toBe(201);
    const offered = (await chw.get("/api/note-templates")).body as { id: string; name: string; serviceName: string; contactResult: string }[];
    expect(offered[offered.length - 1]).toMatchObject({ id: created.body.id, name, serviceName: item.label, contactResult: "contacted" });
    expect((await admin.post("/api/admin/note-templates", { name: name.toLowerCase(), body: "x" })).status).toBe(409);
  });

  it("take only a current note service", async () => {
    const item = await service();
    await admin.post(`/api/admin/config/items/${item.id}/retire`);
    expect((await admin.post("/api/admin/note-templates", { name: unique("T "), body: "x", serviceId: item.id })).status).toBe(422);
    const other = (await add("referral_partners", { label: unique("Agency ") })).body as Item;
    expect((await admin.post("/api/admin/note-templates", { name: unique("T "), body: "x", serviceId: other.id })).status).toBe(422);
  });

  it("keep loading after their service is retired, saying so, and go when retired themselves", async () => {
    const item = await service();
    const t = (await admin.post("/api/admin/note-templates", { name: unique("T "), body: "x", serviceId: item.id })).body;
    await admin.post(`/api/admin/config/items/${item.id}/retire`);
    const offered = ((await chw.get("/api/note-templates")).body as { id: string; serviceRetired: boolean }[]).find((x) => x.id === t.id);
    expect(offered?.serviceRetired).toBe(true);
    expect((await admin.post(`/api/admin/note-templates/${t.id}/retire`)).status).toBe(200);
    expect(((await chw.get("/api/note-templates")).body as { id: string }[]).map((x) => x.id)).not.toContain(t.id);
    expect((await admin.patch(`/api/admin/note-templates/${t.id}`, { body: "y" })).status).toBe(409);
    expect((await admin.post(`/api/admin/note-templates/${t.id}/restore`)).status).toBe(200);
    expect((await auditFor(t.id, "config.template_retired")).length).toBe(1);
  });
});
