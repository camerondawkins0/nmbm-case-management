import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, participantTags } from "@nmbm/db";
import { and, eq } from "drizzle-orm";
import { addDays, clientTagState, todayInOrg } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit, unique } from "./support/fixtures.js";

// Client tags: the contract or funded program a client is served under.
// A Settings list of tags, put on a client with optional start and end
// days; current worked out from those days, never stored.

let app: FastifyInstance;
let db: Db;
let admin: Client;
let chw: Client;
let otherChw: Client;
let director: Client;
let intern: Client;
let chwId: string;
let directorId: string;
let internId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  admin = await signIn(app, (await staff(db, "system_administrator")).email);
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
  const i = await staff(db, "apcc_acsw_intern");
  internId = i.id;
  intern = await signIn(app, i.email);
});
afterAll(async () => app?.close());

type Tag = { id: string; tagId: string; label: string; startsOn: string | null; endsOn: string | null; state: string; tagRetired: boolean };
type Chip = { id: string; label: string };

const today = () => todayInOrg();
const newTag = async (label = unique("Contract ")) => {
  const res = await admin.post("/api/admin/config/lists/client_tags/items", { label });
  expect(res.status).toBe(201);
  return res.body as { id: string; label: string };
};
const client = (workerId = chwId) => admit(db, { workerId, actorId: directorId });
const tagClient = (participantId: string, body: Record<string, unknown>, as: Client = chw) =>
  as.post(`/api/participants/${participantId}/tags`, body);
const tagsOn = async (participantId: string, as: Client = chw) =>
  (await as.get(`/api/participants/${participantId}`)).body.tags as Tag[];
const chipsOn = async (participantId: string, as: Client = chw, url = "/api/participants") =>
  ((await as.get(url)).body as { id: string; tags: Chip[] }[]).find((r) => r.id === participantId)?.tags;

describe("the list of tags", () => {
  it("is kept by the administrator, not by the people who tag clients", async () => {
    expect((await chw.post("/api/admin/config/lists/client_tags/items", { label: unique("T") })).status).toBe(403);
    const tag = await newTag();
    const lists = await admin.get("/api/admin/config");
    expect(lists.body.lists.client_tags.items.map((i: { id: string }) => i.id)).toContain(tag.id);
  });

  it("is offered to whoever can tag, even holding nothing else the lists are read for", async () => {
    const tagOnly = await signIn(app, (await staffWith(db, ["participants.read.own", "participants.tag"])).email);
    const tag = await newTag();
    const res = await tagOnly.get("/api/config/lists");
    expect(res.status).toBe(200);
    expect(res.body.client_tags.map((i: { id: string }) => i.id)).toContain(tag.id);
  });

  it("counts the clients carrying each tag for the administrator, removed ones aside", async () => {
    const tag = await newTag();
    const a = await client();
    const b = await client();
    await tagClient(a.participantId, { tagId: tag.id });
    const onB = await tagClient(b.participantId, { tagId: tag.id });
    await chw.post(`/api/participant-tags/${onB.body.id}/remove`);
    const lists = await admin.get("/api/admin/config");
    const item = lists.body.lists.client_tags.items.find((i: { id: string }) => i.id === tag.id);
    expect(item.clientsUsing).toBe(1);
  });
});

describe("tagging a client", () => {
  it("puts a tag on the record and the Clients list, and audits it by name", async () => {
    const tag = await newTag();
    const c = await client();
    const res = await tagClient(c.participantId, { tagId: tag.id, startsOn: addDays(today(), -30) });
    expect(res.status).toBe(201);
    const [onRecord] = await tagsOn(c.participantId);
    expect(onRecord).toMatchObject({ id: res.body.id, tagId: tag.id, label: tag.label, state: "current", endsOn: null });
    expect(await chipsOn(c.participantId)).toEqual([{ id: tag.id, label: tag.label }]);
    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, c.participantId), eq(auditLog.action, "participant_tag.added")));
    expect(audit).toHaveLength(1);
    expect(audit[0].detail).toContain(tag.label);
  });

  it("works out current, upcoming and ended from the days, both days counting", async () => {
    const [a, b, c, d] = [await newTag(), await newTag(), await newTag(), await newTag()];
    const p = await client();
    await tagClient(p.participantId, { tagId: a.id, startsOn: addDays(today(), 1) });
    await tagClient(p.participantId, { tagId: b.id, endsOn: addDays(today(), -1) });
    await tagClient(p.participantId, { tagId: c.id, startsOn: today(), endsOn: today() });
    await tagClient(p.participantId, { tagId: d.id });
    const states = Object.fromEntries((await tagsOn(p.participantId)).map((t) => [t.tagId, t.state]));
    expect(states).toEqual({ [a.id]: "upcoming", [b.id]: "ended", [c.id]: "current", [d.id]: "current" });
    // Only what applies today is a chip on the list.
    expect((await chipsOn(p.participantId))!.map((t) => t.id).sort()).toEqual([c.id, d.id].sort());
    // Nothing about it is stored: the table has no state to go stale.
    const [row] = await db.select().from(participantTags).where(eq(participantTags.tagId, a.id));
    expect(Object.keys(row)).not.toContain("state");
    expect(clientTagState({ startsOn: null, endsOn: "2026-01-31" }, "2026-01-31")).toBe("current");
    expect(clientTagState({ startsOn: null, endsOn: "2026-01-31" }, "2026-02-01")).toBe("ended");
  });

  it("refuses an end before the start, sent together or one at a time", async () => {
    const tag = await newTag();
    const p = await client();
    expect((await tagClient(p.participantId, { tagId: tag.id, startsOn: today(), endsOn: addDays(today(), -1) })).status).toBe(400);
    const ok = await tagClient(p.participantId, { tagId: tag.id, startsOn: today() });
    const res = await chw.patch(`/api/participant-tags/${ok.body.id}`, { endsOn: addDays(today(), -1) });
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/end date can't be before/);
  });

  it("takes only a tag from the client tags list, and never a retired one", async () => {
    const p = await client();
    const goalCat = await admin.post("/api/admin/config/lists/care_plan_goal_categories/items", { label: unique("Cat ") });
    expect((await tagClient(p.participantId, { tagId: goalCat.body.id })).status).toBe(422);
    expect((await tagClient(p.participantId, { tagId: crypto.randomUUID() })).status).toBe(422);

    const tag = await newTag();
    const kept = await tagClient(p.participantId, { tagId: tag.id });
    expect((await admin.post(`/api/admin/config/items/${tag.id}/retire`)).status).toBe(200);
    const other = await client();
    expect((await tagClient(other.participantId, { tagId: tag.id })).status).toBe(422);
    // Retiring leaves it on the clients who have it, and their dates can
    // still change: ending a contract that's no longer offered is the usual case.
    const [onRecord] = await tagsOn(p.participantId);
    expect(onRecord).toMatchObject({ id: kept.body.id, tagRetired: true, state: "current" });
    expect((await chw.patch(`/api/participant-tags/${kept.body.id}`, { endsOn: today() })).status).toBe(200);
  });

  it("refuses overlapping periods of one tag, but takes separate terms and other tags", async () => {
    const tag = await newTag();
    const other = await newTag();
    const p = await client();
    const first = await tagClient(p.participantId, { tagId: tag.id, startsOn: "2026-01-01", endsOn: "2026-03-31" });
    expect(first.status).toBe(201);
    const clash = await tagClient(p.participantId, { tagId: tag.id, startsOn: "2026-03-31" });
    expect(clash.status).toBe(409);
    expect(clash.body.message).toContain(tag.label);
    // Open at the start reaches back over the first term.
    expect((await tagClient(p.participantId, { tagId: tag.id, endsOn: "2026-02-01" })).status).toBe(409);
    expect((await tagClient(p.participantId, { tagId: tag.id })).status).toBe(409);
    expect((await tagClient(p.participantId, { tagId: tag.id, startsOn: "2026-04-01" })).status).toBe(201);
    expect((await tagClient(p.participantId, { tagId: other.id, startsOn: "2026-01-01" })).status).toBe(201);
    // Moving the first term into the second is refused too.
    expect((await chw.patch(`/api/participant-tags/${first.body.id}`, { endsOn: null })).status).toBe(409);
    expect((await tagsOn(p.participantId)).filter((t) => t.tagId === tag.id)).toHaveLength(2);
  });

  it("holds when two people add the same tag at once", async () => {
    const tag = await newTag();
    const p = await client();
    // Dated, so it's the lock that holds and not the open-ended index.
    const term = { tagId: tag.id, startsOn: "2026-01-01", endsOn: "2026-06-30" };
    const results = await Promise.all([tagClient(p.participantId, term), tagClient(p.participantId, { ...term, startsOn: "2026-02-01" }, director)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await tagsOn(p.participantId)).toHaveLength(1);
  });

  it("keeps two open-ended periods of one tag out in the database too", async () => {
    const tag = await newTag();
    const p = await client();
    const row = { participantId: p.participantId, tagId: tag.id, addedById: chwId };
    await db.insert(participantTags).values(row);
    await expect(db.insert(participantTags).values(row)).rejects.toThrow();
    await expect(
      db.insert(participantTags).values({ ...row, startsOn: "2026-02-01", endsOn: "2026-01-01" }),
    ).rejects.toThrow();
  });

  it("changes a tag's dates, and a save that changes nothing writes nothing", async () => {
    const tag = await newTag();
    const p = await client();
    const added = await tagClient(p.participantId, { tagId: tag.id, startsOn: "2026-01-01" });
    const res = await chw.patch(`/api/participant-tags/${added.body.id}`, { endsOn: addDays(today(), -1) });
    expect(res.status).toBe(200);
    expect((await tagsOn(p.participantId))[0]).toMatchObject({ startsOn: "2026-01-01", endsOn: addDays(today(), -1), state: "ended" });
    expect(await chipsOn(p.participantId)).toEqual([]);
    // A blank date box clears the date.
    expect((await chw.patch(`/api/participant-tags/${added.body.id}`, { endsOn: "" })).status).toBe(200);
    expect((await tagsOn(p.participantId))[0]).toMatchObject({ endsOn: null, state: "current" });
    await chw.patch(`/api/participant-tags/${added.body.id}`, { startsOn: "2026-01-01" });
    const changes = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, p.participantId), eq(auditLog.action, "participant_tag.dates_changed")));
    expect(changes).toHaveLength(2);
    expect((await chw.patch(`/api/participant-tags/${added.body.id}`, {})).status).toBe(400);
  });

  it("removes a tag without deleting it, once, and lets it be added again", async () => {
    const tag = await newTag();
    const p = await client();
    const added = await tagClient(p.participantId, { tagId: tag.id });
    expect((await chw.post(`/api/participant-tags/${added.body.id}/remove`)).status).toBe(200);
    expect(await tagsOn(p.participantId)).toEqual([]);
    expect(await chipsOn(p.participantId)).toEqual([]);
    const [row] = await db.select().from(participantTags).where(eq(participantTags.id, added.body.id));
    expect(row.removedAt).not.toBeNull();
    expect(row.removedById).toBe(chwId);
    expect((await chw.post(`/api/participant-tags/${added.body.id}/remove`)).status).toBe(409);
    expect((await chw.patch(`/api/participant-tags/${added.body.id}`, { endsOn: today() })).status).toBe(409);
    expect((await tagClient(p.participantId, { tagId: tag.id })).status).toBe(201);
    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, p.participantId), eq(auditLog.action, "participant_tag.removed")));
    expect(audit).toHaveLength(1);
  });
});

describe("who can tag whom", () => {
  it("needs Tag clients: an intern who can update the client's details can't tag them", async () => {
    const tag = await newTag();
    const p = await client(internId);
    expect((await intern.get(`/api/participants/${p.participantId}`)).status).toBe(200);
    expect((await tagClient(p.participantId, { tagId: tag.id }, intern)).status).toBe(403);
    const added = await tagClient(p.participantId, { tagId: tag.id }, director);
    expect(added.status).toBe(201);
    expect((await intern.patch(`/api/participant-tags/${added.body.id}`, { endsOn: today() })).status).toBe(403);
    expect((await intern.post(`/api/participant-tags/${added.body.id}/remove`)).status).toBe(403);
    // Reading isn't tagging: the intern still sees what their client is under.
    expect((await tagsOn(p.participantId, intern)).map((t) => t.tagId)).toEqual([tag.id]);
  });

  it("keeps a worker to their own caseload, answering someone else's client as a missing one", async () => {
    const tag = await newTag();
    const p = await client();
    const theirs = await tagClient(p.participantId, { tagId: tag.id });
    const missing = crypto.randomUUID();

    const add = await tagClient(p.participantId, { tagId: tag.id, startsOn: "2030-01-01" }, otherChw);
    const addMissing = await tagClient(missing, { tagId: tag.id }, otherChw);
    expect(add.status).toBe(404);
    expect(add.body).toEqual(addMissing.body);

    const patch = await otherChw.patch(`/api/participant-tags/${theirs.body.id}`, { endsOn: today() });
    const patchMissing = await otherChw.patch(`/api/participant-tags/${missing}`, { endsOn: today() });
    expect(patch.status).toBe(404);
    expect(patch.body).toEqual(patchMissing.body);

    const remove = await otherChw.post(`/api/participant-tags/${theirs.body.id}/remove`);
    const removeMissing = await otherChw.post(`/api/participant-tags/${missing}/remove`);
    expect(remove.status).toBe(404);
    expect(remove.body).toEqual(removeMissing.body);

    expect(await tagsOn(p.participantId)).toMatchObject([{ id: theirs.body.id, endsOn: null }]);
    // Somebody who sees every client tags any of them.
    expect((await director.patch(`/api/participant-tags/${theirs.body.id}`, { endsOn: today() })).status).toBe(200);
  });

  it("leaves a closed record read-only for its former worker, tags included", async () => {
    const tag = await newTag();
    const p = await client();
    const added = await tagClient(p.participantId, { tagId: tag.id });
    expect((await director.post(`/api/episodes/${p.episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    expect((await tagsOn(p.participantId)).map((t) => t.id)).toEqual([added.body.id]);
    expect((await chw.patch(`/api/participant-tags/${added.body.id}`, { endsOn: today() })).status).toBe(404);
    // Still on the closed list, with its chips.
    expect(await chipsOn(p.participantId, director, "/api/participants?status=closed")).toEqual([{ id: tag.id, label: tag.label }]);
    expect((await director.patch(`/api/participant-tags/${added.body.id}`, { endsOn: today() })).status).toBe(200);
  });
});

describe("tags elsewhere", () => {
  it("are in reports: a column of today's tags on any client subject, and a subject of their own", async () => {
    // Holds a caseload of their own, so the report has something to leave out.
    const r = await staffWith(db, ["participants.read.own", "notes.write", "reports.run"]);
    const reporter = await signIn(app, r.email);
    const reporterId = r.id;
    const tag = await newTag();
    const later = await newTag();
    const mine = await client(reporterId);
    const notMine = await client();
    await tagClient(mine.participantId, { tagId: tag.id, startsOn: "2026-01-01" }, director);
    await tagClient(mine.participantId, { tagId: later.id, startsOn: addDays(today(), 10) }, director);
    const removed = await tagClient(mine.participantId, { tagId: later.id, startsOn: "2020-01-01", endsOn: "2020-12-31" }, director);
    await director.post(`/api/participant-tags/${removed.body.id}/remove`);
    await tagClient(notMine.participantId, { tagId: tag.id }, director);

    const clients = await reporter.post("/api/reports/run", {
      subject: "clients",
      columns: ["client_ref", "tags"],
      filters: [{ column: "tags", op: "contains", value: tag.label }],
    });
    expect(clients.status).toBe(200);
    // The upcoming tag isn't one of today's; the other worker's client isn't theirs to see.
    expect(clients.body.rows).toEqual([{ client_ref: mine.participantId.slice(0, 8).toUpperCase(), tags: tag.label }]);

    const subject = await reporter.post("/api/reports/run", {
      subject: "client_tags",
      columns: ["tag", "state", "starts_on", "client_status"],
      filters: [],
    });
    expect(subject.status).toBe(200);
    const rows = subject.body.rows as { tag: string; state: string; starts_on: string; client_status: string }[];
    expect(rows.map((r) => [r.tag, r.state]).sort()).toEqual([[later.label, "Upcoming"], [tag.label, "Current"]].sort());
    expect(rows.every((r) => r.client_status === "Active")).toBe(true);
  });

  it("are in the whole-record export, ended ones too", async () => {
    const tag = await newTag();
    const p = await client();
    await tagClient(p.participantId, { tagId: tag.id, startsOn: "2025-01-01", endsOn: "2025-12-31" }, director);
    const res = await director.post(`/api/participants/${p.participantId}/record-export`, { purpose: "participant_request" });
    expect(res.status).toBe(200);
    expect(res.body.tags).toEqual([{ label: tag.label, startsOn: "2025-01-01", endsOn: "2025-12-31", state: "ended" }]);
  });
});
