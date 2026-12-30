import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { authorsOn, filterHistory, NO_SERVICE, servicesOn, type HistoryNote } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, admit, unique } from "./support/fixtures.js";

// The filters over a record's contact history: by service, by who wrote
// it, and by whether the client was reached.

const note = (id: string, extra: Partial<HistoryNote> = {}) => ({
  id,
  contactResult: "contacted" as const,
  authorId: "w1",
  authorName: "Tasha",
  serviceId: null,
  serviceName: null,
  serviceParentId: null,
  serviceParentName: null,
  ...extra,
});
const search = { serviceId: "h1", serviceName: "Housing: Rental search", serviceParentId: "h", serviceParentName: "Housing" };
const movein = { serviceId: "h2", serviceName: "Housing: Move-in", serviceParentId: "h", serviceParentName: "Housing" };
const legal = { serviceId: "l", serviceName: "Legal" };
const notes = [
  note("1", search),
  note("2", { ...movein, authorId: "w2", authorName: "Luis" }),
  note("3", { ...legal, contactResult: "no_contact" }),
  note("4", { contactResult: "no_contact", authorId: "w2", authorName: "Luis" }),
];
const any = { service: "", author: "", result: "" };
const ids = (filter: Partial<typeof any>) => filterHistory(notes, { ...any, ...filter }).map((n) => n.id).join("");

describe("filtering the contact history", () => {
  it("narrows by each filter, and by all of them together", () => {
    expect(ids({})).toBe("1234");
    expect(ids({ result: "contacted" })).toBe("12");
    expect(ids({ result: "no_contact" })).toBe("34");
    expect(ids({ author: "w2" })).toBe("24");
    expect(ids({ author: "w2", result: "no_contact" })).toBe("4");
    expect(ids({ service: "l", author: "w2" })).toBe("");
  });

  it("takes in a service's subcategories, each of which can be chosen alone", () => {
    expect(ids({ service: "h" })).toBe("12");
    expect(ids({ service: "h2" })).toBe("2");
    expect(ids({ service: NO_SERVICE })).toBe("4");
  });

  it("offers only what's on these notes", () => {
    expect(servicesOn(notes).map((s) => s.label)).toEqual(["Housing", "Housing: Move-in", "Housing: Rental search", "Legal", "No service recorded"]);
    // Over one subcategory, the service would show the same notes.
    expect(servicesOn([notes[0]!, notes[2]!]).map((s) => s.label)).toEqual(["Housing: Rental search", "Legal"]);
    // Unless it was noted by itself too.
    expect(servicesOn([notes[0]!, note("5", { serviceId: "h", serviceName: "Housing" })]).map((s) => s.id)).toEqual(["h", "h1"]);
    expect(servicesOn([notes[3]!])).toEqual([]);
    expect(authorsOn(notes)).toEqual([{ id: "w2", name: "Luis" }, { id: "w1", name: "Tasha" }]);
  });
});

describe("the record's notes", () => {
  let app: FastifyInstance;
  let db: Db;
  let chw: Client;
  let admin: Client;
  let chwId: string;
  let adminId: string;

  beforeAll(async () => {
    ({ app, db } = await startApp());
    const w = await staff(db, "community_health_worker");
    chwId = w.id;
    chw = await signIn(app, w.email);
    const a = await staff(db, "system_administrator");
    adminId = a.id;
    admin = await signIn(app, a.email);
  });
  afterAll(async () => app?.close());

  it("say which service a subcategory is under", async () => {
    const add = async (body: object) => {
      const res = await admin.post("/api/admin/config/lists/note_services/items", body);
      expect(res.status).toBe(201);
      return res.body as { id: string; label: string };
    };
    const service = await add({ label: unique("Service ") });
    const sub = await add({ label: unique("Part "), parentId: service.id });
    const p = await admit(db, { workerId: chwId, actorId: adminId });
    for (const serviceId of [service.id, sub.id, null]) {
      expect((await chw.post("/api/notes", { ...p, contactResult: "contacted", body: "A contact.", serviceId })).status).toBe(201);
    }
    const listed = (await chw.get(`/api/participants/${p.participantId}`)).body.notes as HistoryNote[];
    const parentOf = (id: string | null) => {
      const n = listed.find((x) => x.serviceId === id)!;
      return [n.serviceParentId, n.serviceParentName];
    };
    expect(parentOf(sub.id)).toEqual([service.id, service.label]);
    expect(parentOf(service.id)).toEqual([null, null]);
    expect(parentOf(null)).toEqual([null, null]);
  });
});
