import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@nmbm/db";
import { auditLog, episodes, noteDrafts, notes } from "@nmbm/db";
import { DEFAULT_SESSION_IDLE_MINUTES, type NoteDraftContent } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, admit, isoDaysAgo } from "./support/fixtures.js";

// Notes saved as they're typed (migration 0052; Cameron, 2026-12-26): a
// closed tab or the idle sign-out doesn't lose one. A draft is its
// author's alone and isn't on the record until they save it as a note.

let app: FastifyInstance;
let db: Db;
let chw: Client;
let chwId: string;
let chwEmail: string;
let otherChw: Client;
let director: Client;
let directorId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chwEmail = w.email;
  chw = await signIn(app, w.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
});
afterAll(async () => app?.close());
afterEach(() => vi.useRealTimers());

const content = (over: Partial<NoteDraftContent> = {}): NoteDraftContent => ({
  templateId: "",
  contactResult: "contacted",
  serviceDate: isoDaysAgo(0),
  serviceId: "",
  goalId: "",
  body: "Half a sen",
  clinical: {
    sessionType: "individual",
    startTime: "",
    endTime: "",
    diagnosis: "",
    dangerTo: [],
    progress: "",
    response: [],
    changes: "",
    mentalStatus: {},
    sections: {},
  },
  answers: {},
  ...over,
});

const client = () => admit(db, { workerId: chwId, actorId: directorId });
const save = (id: string, participantId: string, revision: number, over: Partial<NoteDraftContent> = {}, as = chw) =>
  as.put(`/api/note-drafts/${id}`, { participantId, revision, content: content(over) });
const saveEdit = (noteId: string, revision: number, over: Partial<NoteDraftContent> = {}, as = chw) =>
  as.put(`/api/notes/${noteId}/draft`, { revision, content: content(over) });
const mine = async (participantId: string, as = chw) => (await as.get(`/api/note-drafts?participantId=${participantId}`)).body as { id: string; noteId: string | null }[];

async function started() {
  const ids = await client();
  const id = randomUUID();
  const res = await save(id, ids.participantId, 0);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { ...ids, id };
}
async function written() {
  const ids = await client();
  const res = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Home visit." });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { ...ids, noteId: res.body.note.id as string };
}

describe("a note is saved while it's being written", () => {
  it("keeps it as typed, however unfinished, and gives it back", async () => {
    const ids = await client();
    const id = randomUUID();
    const typed = {
      serviceDate: "",
      clinical: { ...content().clinical, startTime: "10:00", sections: { subjective: "On ed" } },
      answers: { [randomUUID()]: "Bus pa", [randomUUID()]: { row: ["a"] } },
    };
    const first = await save(id, ids.participantId, 0, typed);
    expect(first.body).toMatchObject({ id, status: "draft", revision: 1, noteId: null });
    expect(first.body.savedAt).toBeTruthy();
    expect((await save(id, ids.participantId, 1, { ...typed, body: "Half a sentence" })).body.revision).toBe(2);
    const back = await chw.get(`/api/note-drafts/${id}`);
    expect(back.body.content).toEqual(content({ ...typed, body: "Half a sentence" }));
    const [listed] = (await chw.get("/api/note-drafts")).body.filter((d: { id: string }) => d.id === id);
    expect(listed).toMatchObject({ participantId: ids.participantId, noteId: null, excerpt: "Half a sentence" });
  });

  it("allows several unfinished notes about one client", async () => {
    const a = await started();
    const second = randomUUID();
    await save(second, a.participantId, 0, { body: "Voicemail" });
    expect((await mine(a.participantId)).map((d) => d.id).sort()).toEqual([a.id, second].sort());
  });

  it("isn't on the record, the review queue or the no-contact count", async () => {
    const ids = await client();
    await save(randomUUID(), ids.participantId, 0, { contactResult: "no_contact", body: "UNSAVED-WORDS" });
    const record = await chw.get(`/api/participants/${ids.participantId}`);
    expect(record.body.notes).toEqual([]);
    expect(record.body.consecutiveNoContacts).toBe(0);
    expect(JSON.stringify((await director.get("/api/notes/awaiting-review")).body)).not.toContain("UNSAVED-WORDS");
    expect(await db.select().from(notes).where(eq(notes.participantId, ids.participantId))).toEqual([]);
  });

  it("is its author's alone, even from somebody who can read every record", async () => {
    const { id, participantId } = await started();
    for (const other of [director, otherChw]) {
      const read = await other.get(`/api/note-drafts/${id}`);
      const missing = await other.get(`/api/note-drafts/${randomUUID()}`);
      expect(read.status).toBe(404);
      expect(read.body).toEqual(missing.body);
      expect((await other.post(`/api/note-drafts/${id}/discard`)).status).toBe(404);
      expect(await mine(participantId, other)).toEqual([]);
    }
    // The page left open, somebody else now signed in to the browser.
    const over = await save(id, participantId, 1, { body: "Theirs" }, director);
    expect([over.status, over.body.error]).toEqual([409, "not_your_draft"]);
    expect((await chw.get(`/api/note-drafts/${id}`)).body.content.body).toBe("Half a sen");
  });

  it("starts only on a client of the writer's, and follows the caseload", async () => {
    const { id, participantId } = await started();
    expect((await save(randomUUID(), participantId, 0, {}, otherChw)).status).toBe(404);
    const next = await staff(db, "community_health_worker");
    const moved = await director.post(`/api/participants/${participantId}/assignment`, { workerId: next.id });
    expect(moved.status, JSON.stringify(moved.body)).toBeLessThan(300);
    expect(await mine(participantId)).toEqual([]);
    expect((await chw.get(`/api/note-drafts/${id}`)).status).toBe(404);
    expect((await save(id, participantId, 1)).status).toBe(404);
  });

  it("needs an open stay to start or be offered, and is kept through a closed one", async () => {
    const ids = await client();
    const id = randomUUID();
    expect((await save(id, ids.participantId, 0, {}, director)).status).toBe(200);
    const stay = (status: "open" | "closed", endDate: string | null) =>
      db.update(episodes).set({ status, endDate }).where(eq(episodes.id, ids.episodeId));
    await stay("closed", isoDaysAgo(0));
    expect((await save(randomUUID(), ids.participantId, 0, {}, director)).status).toBe(409);
    expect(await mine(ids.participantId, director)).toEqual([]);
    // Closed while it was being typed: what's typed is still kept.
    expect((await save(id, ids.participantId, 1, { body: "Kept" }, director)).status).toBe(200);
    await stay("open", null);
    expect((await mine(ids.participantId, director)).map((d) => d.id)).toEqual([id]);
  });

  it("refuses a save made from a copy another tab has saved past", async () => {
    const { id, participantId } = await started();
    expect((await save(id, participantId, 1, { body: "Tab one" })).status).toBe(200);
    const stale = await save(id, participantId, 1, { body: "Tab two" });
    expect([stale.status, stale.body.error]).toEqual([409, "draft_changed"]);
    expect((await chw.get(`/api/note-drafts/${id}`)).body.content.body).toBe("Tab one");
  });

  it("takes exactly one of several first saves at once", async () => {
    const ids = await client();
    const id = randomUUID();
    const all = await Promise.all([1, 2, 3].map((n) => save(id, ids.participantId, 0, { body: `Tab ${n}` })));
    expect(all.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  });

  it("refuses what isn't a note's form, and an id that isn't one", async () => {
    const ids = await client();
    const id = randomUUID();
    expect((await chw.put(`/api/note-drafts/${id}`, { participantId: ids.participantId, revision: 0, content: { body: "x" } })).status).toBe(400);
    expect((await save(id, ids.participantId, 0, { body: "x".repeat(50_001) })).status).toBe(400);
    expect((await save("not-an-id", ids.participantId, 0)).status).toBe(404);
    expect(await mine(ids.participantId)).toEqual([]);
  });

  it("leaves one line in the trail when it's started, with nothing typed in it", async () => {
    const { id, participantId } = await started();
    await save(id, participantId, 1, { body: "More" });
    const lines = await db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(lines.map((l) => [l.action, l.actorUserId, l.detail])).toEqual([["note.draft_started", chwId, null]]);
  });
});

describe("saving the note ends its draft", () => {
  it("files the note, and the draft says which it became", async () => {
    const { id, ...ids } = await started();
    const res = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Whole sentence.", draftId: id });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await mine(ids.participantId)).toEqual([]);
    expect((await chw.get(`/api/note-drafts/${id}`)).body).toMatchObject({ status: "submitted", submittedNoteId: res.body.note.id });
    // A save still on its way, or another tab's, doesn't bring it back.
    const late = await save(id, ids.participantId, 1, { body: "Late" });
    expect([late.status, late.body.error]).toEqual([409, "not_a_draft"]);
    expect((await chw.post(`/api/note-drafts/${id}/discard`)).status).toBe(409);
  });

  it("files it once however many times it's sent", async () => {
    const { id, ...ids } = await started();
    const send = () => chw.post("/api/notes", { ...ids, contactResult: "no_contact", body: "Voicemail.", draftId: id });
    const all = await Promise.all([send(), send(), send()]);
    expect(all.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(all.filter((r) => r.status === 409).map((r) => r.body.error)).toEqual(["draft_submitted", "draft_submitted"]);
    expect(await db.select().from(notes).where(eq(notes.participantId, ids.participantId))).toHaveLength(1);
  });

  it("keeps the draft when the note is refused", async () => {
    const { id, ...ids } = await started();
    expect((await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: " ", draftId: id })).status).toBe(422);
    expect((await mine(ids.participantId)).map((d) => d.id)).toEqual([id]);
  });

  it("takes a note saved before its first autosave", async () => {
    const ids = await client();
    expect((await chw.post("/api/notes", { ...ids, contactResult: "contacted", body: "Quick.", draftId: randomUUID() })).status).toBe(201);
  });

  it("doesn't file one person's draft in another's name, or on another client", async () => {
    const { id, ...ids } = await started();
    const theirs = await director.post("/api/notes", { ...ids, contactResult: "contacted", body: "Taken.", draftId: id });
    expect([theirs.status, theirs.body.error]).toEqual([409, "not_your_draft"]);
    const elsewhere = await client();
    expect((await chw.post("/api/notes", { ...elsewhere, contactResult: "contacted", body: "Mixed up.", draftId: id })).status).toBe(404);
    expect(await db.select().from(notes).where(inArray(notes.participantId, [ids.participantId, elsewhere.participantId]))).toEqual([]);
  });
});

describe("throwing a draft away", () => {
  it("takes it off the lists, keeps the row, and says so once in the trail", async () => {
    const { id, participantId } = await started();
    expect((await chw.post(`/api/note-drafts/${id}/discard`)).status).toBe(200);
    expect((await chw.post(`/api/note-drafts/${id}/discard`)).status).toBe(200);
    expect(await mine(participantId)).toEqual([]);
    expect((await save(id, participantId, 1)).body.error).toBe("not_a_draft");
    const [row] = await db.select().from(noteDrafts).where(eq(noteDrafts.id, id));
    expect(row!.discardedAt).toBeTruthy();
    expect(row!.content.body).toBe("Half a sen");
    const lines = await db.select().from(auditLog).where(and(eq(auditLog.entityId, id), eq(auditLog.action, "note.draft_discarded")));
    expect(lines).toHaveLength(1);
  });
});

describe("changes to a submitted note are saved while they're made", () => {
  it("leaves the note as it was until they're saved, and is shown only to its author", async () => {
    const { noteId, participantId } = await written();
    expect((await chw.get(`/api/notes/${noteId}`)).body.draft).toBeNull();
    expect((await saveEdit(noteId, 0, { body: "Home visit, and" })).body).toMatchObject({ noteId, revision: 1 });
    expect((await saveEdit(noteId, 1, { body: "Home visit, and a ride" })).body.revision).toBe(2);
    const page = (await chw.get(`/api/notes/${noteId}`)).body;
    expect(page.body).toBe("Home visit.");
    expect(page.draft.content.body).toBe("Home visit, and a ride");
    expect(page.earlierVersions).toEqual([]);
    expect((await mine(participantId)).map((d) => d.noteId)).toEqual([noteId]);
    expect((await director.get(`/api/notes/${noteId}`)).body.draft).toBeNull();
    expect((await director.get(`/api/notes/${noteId}/draft`)).status).toBe(404);
  });

  it("is only the author's to start", async () => {
    const { noteId } = await written();
    expect((await saveEdit(noteId, 0, {}, director)).status).toBe(409);
    expect((await saveEdit(noteId, 0, {}, otherChw)).status).toBe(404);
  });

  it("ends when the changes are saved, and a late save doesn't bring it back", async () => {
    const { noteId, participantId } = await written();
    await saveEdit(noteId, 0, { body: "Changed" });
    expect((await chw.patch(`/api/notes/${noteId}`, { body: "Changed." })).status).toBe(200);
    expect(await mine(participantId)).toEqual([]);
    expect((await chw.get(`/api/notes/${noteId}`)).body.draft).toBeNull();
    expect((await saveEdit(noteId, 1, { body: "Late" })).body.error).toBe("not_a_draft");
    // Changing it again later is a new draft.
    expect((await saveEdit(noteId, 0, { body: "Again" })).body.revision).toBe(1);
  });

  it("stays when the changes are refused", async () => {
    const { noteId } = await written();
    await saveEdit(noteId, 0, { body: "Changed" });
    expect((await chw.patch(`/api/notes/${noteId}`, { body: "Changed.", serviceDate: "2999-01-01" })).status).toBe(422);
    expect((await chw.get(`/api/notes/${noteId}`)).body.draft.content.body).toBe("Changed");
  });

  it("is one draft however many tabs start it", async () => {
    const { noteId, participantId } = await written();
    const all = await Promise.all([1, 2, 3].map((n) => saveEdit(noteId, 0, { body: `Tab ${n}` })));
    expect(all.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await mine(participantId)).toHaveLength(1);
  });

  it("can be thrown away, leaving the note alone", async () => {
    const { noteId } = await written();
    const { id } = (await saveEdit(noteId, 0, { body: "Never mind" })).body;
    expect((await chw.post(`/api/note-drafts/${id}/discard`)).status).toBe(200);
    expect((await chw.get(`/api/notes/${noteId}`)).body).toMatchObject({ body: "Home visit.", draft: null });
  });
});

describe("the idle sign-out", () => {
  const minutes = (n: number) => vi.setSystemTime(new Date(Date.now() + n * 60_000));

  it("doesn't come while a note is being typed, however long it takes", async () => {
    const ids = await client();
    vi.useFakeTimers({ toFake: ["Date"] });
    const writer = await signIn(app, chwEmail);
    const id = randomUUID();
    for (let revision = 0; revision < 4; revision++) {
      minutes(DEFAULT_SESSION_IDLE_MINUTES - 10);
      expect((await save(id, ids.participantId, revision, { body: `Part ${revision}` }, writer)).status).toBe(200);
    }
  });

  it("still comes to a page left open, which only looks for other tabs' saves", async () => {
    const { id } = await started();
    const { noteId } = await written();
    await saveEdit(noteId, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    const left = await signIn(app, chwEmail);
    minutes(DEFAULT_SESSION_IDLE_MINUTES - 10);
    expect((await left.get(`/api/note-drafts/${id}`)).status).toBe(200);
    expect((await left.get(`/api/notes/${noteId}/draft`)).status).toBe(200);
    minutes(20);
    expect((await left.get(`/api/note-drafts/${id}`)).status).toBe(401);
  });
});
