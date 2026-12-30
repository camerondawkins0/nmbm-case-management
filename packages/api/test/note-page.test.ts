import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { startApp, signIn, client, type Client } from "./support/app.js";
import { staff, staffWith, admit } from "./support/fixtures.js";

// GET /api/notes/:id: one note, for its own page. Reading a note is
// reading the record it's on, so it answers to the record's rules — the
// caseload, read-all, a former worker's window — and a note out of reach
// answers exactly as one that doesn't exist.

let app: FastifyInstance;
let db: Db;
let chw: Client;
let otherChw: Client;
let director: Client;
let chwId: string;
let directorId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  otherChw = await signIn(app, (await staff(db, "community_health_worker")).email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
});
afterAll(async () => app?.close());

async function noteOnCaseload(body = "Home visit; talked through the housing application.") {
  const ids = await admit(db, { workerId: chwId, actorId: directorId });
  const res = await chw.post("/api/notes", { ...ids, contactResult: "contacted", body });
  expect(res.status).toBe(201);
  return { ...ids, noteId: (res.body as { note: { id: string } }).note.id };
}

describe("a note on its own page", () => {
  it("gives the author the note as the record lists it, with who it's about", async () => {
    const { participantId, episodeId, noteId } = await noteOnCaseload();
    const res = await chw.get(`/api/notes/${noteId}`);
    expect(res.status).toBe(200);
    const record = (await chw.get(`/api/participants/${participantId}`)).body as {
      clientId: string;
      firstName: string;
      lastName: string;
      notes: { id: string }[];
    };
    const { participant, goals, earlierVersions, draft, ...note } = res.body as Record<string, unknown> & {
      participant: Record<string, unknown>;
      goals: unknown[];
    };
    // The same shape, field for field, as the record's contact history.
    expect(note).toEqual(record.notes.find((n) => n.id === noteId));
    expect(participant).toMatchObject({
      id: participantId,
      clientId: record.clientId,
      firstName: record.firstName,
      lastName: record.lastName,
      episodeId,
      episodeStatus: "open",
      canWrite: true,
    });
    expect(goals).toEqual([]);
    expect(earlierVersions).toEqual([]);
    expect(draft).toBeNull();
  });

  it("answers a note on another worker's caseload exactly as a note that doesn't exist", async () => {
    const { noteId } = await noteOnCaseload();
    const hidden = await otherChw.get(`/api/notes/${noteId}`);
    const missing = await otherChw.get("/api/notes/00000000-0000-0000-0000-000000000000");
    expect(hidden.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(hidden.body).toEqual(missing.body);
  });

  it("answers a malformed id as not found", async () => {
    expect((await chw.get("/api/notes/not-a-note")).status).toBe(404);
  });

  it("lets a read-all role read any note", async () => {
    const { noteId } = await noteOnCaseload();
    const res = await director.get(`/api/notes/${noteId}`);
    expect(res.status).toBe(200);
    expect((res.body as { participant: { canWrite: boolean } }).participant.canWrite).toBe(true);
  });

  it("needs a permission to read clients, not only to write notes", async () => {
    const { noteId } = await noteOnCaseload();
    const writerOnly = await signIn(app, (await staffWith(db, ["notes.write"])).email);
    expect((await writerOnly.get(`/api/notes/${noteId}`)).status).toBe(403);
    expect((await client(app).get(`/api/notes/${noteId}`)).status).toBe(401);
  });

  it("still shows a closed case's note to its last worker, read-only", async () => {
    const { episodeId, noteId } = await noteOnCaseload();
    expect((await director.post(`/api/episodes/${episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    const res = await chw.get(`/api/notes/${noteId}`);
    expect(res.status).toBe(200);
    expect((res.body as { participant: Record<string, unknown> }).participant).toMatchObject({
      episodeId: null,
      canWrite: false,
    });
    // And another worker still can't.
    expect((await otherChw.get(`/api/notes/${noteId}`)).status).toBe(404);
  });
});
