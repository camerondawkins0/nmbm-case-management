import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { greetingAt, sortRows } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, admit, isoDaysAgo } from "./support/fixtures.js";

// The Clients page's last contact date and the order its rows go in, and
// Today's greeting.

let app: FastifyInstance;
let db: Db;
let chw: Client;
let chwId: string;
let director: Client;
let directorId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const w = await staff(db, "community_health_worker");
  chwId = w.id;
  chw = await signIn(app, w.email);
  const d = await staff(db, "clinical_director");
  directorId = d.id;
  director = await signIn(app, d.email);
});
afterAll(async () => app?.close());

describe("the last contact date", () => {
  const lastContact = async (participantId: string, as = chw) =>
    ((await as.get("/api/participants")).body as { id: string; lastContactDate: string | null }[]).find((r) => r.id === participantId)?.lastContactDate;

  it("is the latest day anyone reached them, whenever it was written up, and not a failed attempt's", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId, startDate: isoDaysAgo(30) });
    const other = await admit(db, { workerId: chwId, actorId: directorId, startDate: isoDaysAgo(30) });
    const note = (serviceDate: string, contactResult: string, as = chw) =>
      as.post("/api/notes", { ...p, contactResult, serviceDate, body: "A contact." });
    expect(await lastContact(p.participantId)).toBeNull();
    expect((await note(isoDaysAgo(9), "no_contact")).status).toBe(201);
    expect(await lastContact(p.participantId)).toBeNull();
    expect((await note(isoDaysAgo(5), "contacted")).status).toBe(201);
    // Written later, about an earlier day.
    expect((await note(isoDaysAgo(8), "contacted")).status).toBe(201);
    expect((await note(isoDaysAgo(1), "no_contact")).status).toBe(201);
    expect(await lastContact(p.participantId)).toBe(isoDaysAgo(5));
    expect(await lastContact(p.participantId, director)).toBe(isoDaysAgo(5));
    expect(await lastContact(other.participantId)).toBeNull();
  });

  it("starts again with a new stay", async () => {
    const p = await admit(db, { workerId: chwId, actorId: directorId, startDate: isoDaysAgo(30) });
    await chw.post("/api/notes", { ...p, contactResult: "contacted", serviceDate: isoDaysAgo(5), body: "A contact." });
    expect((await director.post(`/api/episodes/${p.episodeId}/close`, { closureReason: "completed" })).status).toBe(200);
    const back = await director.post("/api/episodes", { participantId: p.participantId, startDate: isoDaysAgo(0), assignedWorkerId: chwId });
    expect(back.status).toBe(201);
    expect(await lastContact(p.participantId)).toBeNull();
  });
});

describe("sorting the list", () => {
  const rows = [
    { n: "a", v: "NMBM-10000" },
    { n: "b", v: null },
    { n: "c", v: "NMBM-9999" },
    { n: "d", v: "nmbm-9999" },
  ];
  const order = (descending: boolean, blanksAreLeast?: boolean) => sortRows(rows, (r) => r.v, descending, blanksAreLeast).map((r) => r.n).join("");

  it("goes by size within text, leaves ties as they came, and doesn't touch the list it was given", () => {
    expect(order(false)).toBe("cdab");
    expect(order(true)).toBe("acdb");
    expect(rows.map((r) => r.n).join("")).toBe("abcd");
  });

  it("puts a blank last both ways, unless it stands for the least", () => {
    expect(order(false, true)).toBe("bcda");
    expect(order(true, true)).toBe("acdb");
  });

  it("orders days and numbers", () => {
    expect(sortRows(["2026-12-01", "2026-02-10", "2025-12-31"], (d) => d, false)).toEqual(["2025-12-31", "2026-02-10", "2026-12-01"]);
    expect(sortRows([10, 9, 100], (n) => n, true)).toEqual([100, 10, 9]);
  });
});

describe("Today's greeting", () => {
  it("goes by the clock in Long Beach, winter and summer", () => {
    // December: eight hours behind UTC. July: seven.
    expect(greetingAt(new Date("2026-12-30T12:59:00Z"))).toBe("Good evening");
    expect(greetingAt(new Date("2026-12-30T13:00:00Z"))).toBe("Good morning");
    expect(greetingAt(new Date("2026-12-30T19:59:00Z"))).toBe("Good morning");
    expect(greetingAt(new Date("2026-12-30T20:00:00Z"))).toBe("Good afternoon");
    expect(greetingAt(new Date("2026-12-31T00:59:00Z"))).toBe("Good afternoon");
    expect(greetingAt(new Date("2026-12-31T01:00:00Z"))).toBe("Good evening");
    expect(greetingAt(new Date("2026-12-31T08:30:00Z"))).toBe("Good evening");
    expect(greetingAt(new Date("2026-07-01T19:00:00Z"))).toBe("Good afternoon");
  });
});
