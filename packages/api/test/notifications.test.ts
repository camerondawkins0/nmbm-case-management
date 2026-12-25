import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { sessions, userRoles, users, type Db } from "@nmbm/db";
import type { NotificationFeed, NotificationKind } from "@nmbm/shared";
import { startApp, signIn, client, type Client } from "./support/app.js";
import { admit, isoDaysAgo, staff, staffWith } from "./support/fixtures.js";
import { openEpisode } from "../src/modules/episodes/service.js";

// The bell (Cameron, 2026-12-21). What matters is who is told, that each
// line still holds when it's read, and that asking on a timer doesn't
// keep an unattended session open.

let app: FastifyInstance;
let db: Db;
let admin: { id: string; as: Client };
let supervisor: { id: string; as: Client };
let director: { id: string; as: Client };

async function person(role: Parameters<typeof staff>[1]) {
  const user = await staff(db, role);
  return { id: user.id, name: user.displayName, as: await signIn(app, user.email) };
}
const feedOf = async (who: { as: Client }) => (await who.as.get("/api/notifications")).body as NotificationFeed;
// The one about this client, or this thing: the database is shared by
// every test, so other people's work is in a supervisor's list too.
const about = async (who: { as: Client }, kind: NotificationKind, text: string) =>
  (await feedOf(who)).items.find((i) => i.kind === kind && (i.detail?.includes(text) || i.href.includes(text)));

async function caseOf(worker: { id: string }) {
  const { participantId, episodeId, templateId } = await admit(db, { workerId: worker.id, actorId: admin.id });
  const record = (await admin.as.get(`/api/participants/${participantId}`)).body;
  return { participantId, episodeId, templateId, lastName: (record.participant ?? record).lastName as string };
}
async function writeNote(worker: { as: Client }, c: { participantId: string; episodeId: string; templateId: string }) {
  const res = await worker.as.post("/api/notes", {
    participantId: c.participantId,
    episodeId: c.episodeId,
    templateId: c.templateId,
    contactResult: "contacted",
    body: "Met at the office",
  });
  expect(res.status).toBe(201);
  return res.body.note.id as string;
}

beforeAll(async () => {
  ({ app, db } = await startApp());
  admin = await person("system_administrator");
  supervisor = await person("program_manager");
  director = await person("clinical_director");
});
afterAll(async () => app?.close());

describe("notes", () => {
  it("tells whoever signs them off, and stops once somebody has", async () => {
    const chw = await person("community_health_worker");
    const c = await caseOf(chw);
    const id = await writeNote(chw, c);

    const told = await about(supervisor, "note_submitted", c.lastName);
    expect(told).toMatchObject({ read: false, href: "/notes/review" });
    expect(told!.title).toContain(chw.name);
    expect(await about(chw, "note_submitted", c.lastName)).toBeUndefined();

    const second = await person("program_manager");
    // Told by permission at the time, so somebody who joins later isn't.
    expect((await feedOf(second)).items).toEqual([]);

    expect((await supervisor.as.post(`/api/notes/${id}/approve`)).status).toBe(200);
    expect(await about(supervisor, "note_submitted", c.lastName)).toBeUndefined();
  });

  it("goes only to the chain the note is in", async () => {
    const intern = await staffWith(db, ["participants.read.own", "notes.write", "notes.reviewed_clinically"]);
    const as = await signIn(app, intern.email);
    const chwReviewer = await staffWith(db, ["participants.read.all", "notes.approve"]);
    const c = await caseOf(intern);
    await writeNote({ as }, c);
    expect(await about(director, "note_submitted", c.lastName)).toBeDefined();
    expect(await about({ as: await signIn(app, chwReviewer.email) }, "note_submitted", c.lastName)).toBeUndefined();
  });

  it("tells the author when one is returned, and the reviewer when it's fixed", async () => {
    const chw = await person("community_health_worker");
    const c = await caseOf(chw);
    const id = await writeNote(chw, c);
    const first = await about(supervisor, "note_submitted", c.lastName);
    await supervisor.as.post("/api/notifications/read", { ids: [first!.id] });

    await supervisor.as.post(`/api/notes/${id}/return`, { reviewNote: "Say where you met" });
    expect(await about(chw, "note_returned", c.lastName)).toMatchObject({ read: false, href: `/notes/${id}` });
    expect(await about(supervisor, "note_submitted", c.lastName)).toBeUndefined();

    expect((await chw.as.patch(`/api/notes/${id}`, { body: "Met at the main office" })).status).toBe(200);
    expect(await about(chw, "note_returned", c.lastName)).toBeUndefined();
    // The same line, unread again: one per note, not one per round trip.
    const again = (await feedOf(supervisor)).items.filter((i) => i.kind === "note_submitted" && i.detail?.includes(c.lastName));
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: first!.id, read: false });
  });

  it("says nothing about a note nobody has to sign off", async () => {
    const lead = await staffWith(db, ["participants.read.all", "notes.write", "notes.approve"]);
    const c = await caseOf(lead);
    await writeNote({ as: await signIn(app, lead.email) }, c);
    expect(await about(supervisor, "note_submitted", c.lastName)).toBeUndefined();
  });
});

describe("care plans", () => {
  it("tells the approver, then both people on the case what was decided", async () => {
    const chw = await person("community_health_worker");
    const helper = await person("community_health_worker");
    const outsider = await person("community_health_worker");
    const c = await caseOf(chw);
    await supervisor.as.put(`/api/participants/${c.participantId}/secondary-assignment`, { workerId: helper.id });
    const plan = (await chw.as.post("/api/care-plans", { participantId: c.participantId, episodeId: c.episodeId, goals: "Housing" })).body;
    expect((await chw.as.post(`/api/care-plans/${plan.id}/submit`)).status).toBe(200);
    expect(await about(director, "care_plan_submitted", c.lastName)).toMatchObject({ href: "/care-plans/review" });

    await director.as.post(`/api/care-plans/${plan.id}/return`, { reviewNote: "Add a target date" });
    expect(await about(director, "care_plan_submitted", c.lastName)).toBeUndefined();
    for (const who of [chw, helper]) expect(await about(who, "care_plan_returned", c.lastName)).toBeDefined();
    expect(await about(outsider, "care_plan_returned", c.lastName)).toBeUndefined();

    await chw.as.post(`/api/care-plans/${plan.id}/submit`);
    expect(await about(chw, "care_plan_returned", c.lastName)).toBeUndefined();
    await director.as.post(`/api/care-plans/${plan.id}/approve`);
    expect(await about(chw, "care_plan_approved", c.lastName)).toMatchObject({
      href: `/participants/${c.participantId}?tab=care-plan`,
    });
  });
});

describe("clients", () => {
  it("tells whoever a client is given to, and forgets the name when the client moves on", async () => {
    const first = await person("community_health_worker");
    const second = await person("community_health_worker");
    const helper = await person("community_health_worker");
    const c = await caseOf(first);
    expect(await about(first, "client_assigned", c.lastName)).toMatchObject({ href: `/participants/${c.participantId}` });

    expect((await supervisor.as.post(`/api/participants/${c.participantId}/assignment`, { workerId: second.id })).status).toBe(200);
    await supervisor.as.put(`/api/participants/${c.participantId}/secondary-assignment`, { workerId: helper.id });
    expect(await about(second, "client_assigned", c.lastName)).toBeDefined();
    expect(await about(helper, "client_assigned", c.lastName)).toBeDefined();
    // The client is off their caseload, so the name goes too.
    expect(await feedOf(first)).toEqual({ unread: 0, items: [] });
  });

  it("tells them again when the client comes back to them", async () => {
    const chw = await person("community_health_worker");
    const c = await caseOf(chw);
    const given = await about(chw, "client_assigned", c.lastName);
    await chw.as.post("/api/notifications/read", { ids: [given!.id] });
    const closed = await director.as.post(`/api/episodes/${c.episodeId}/close`, { closureReason: "moved", endDate: isoDaysAgo(0) });
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(await about(chw, "client_assigned", c.lastName)).toBeUndefined();

    await openEpisode(db, { participantId: c.participantId, startDate: isoDaysAgo(0), assignedWorkerId: chw.id }, supervisor.id);
    expect(await about(chw, "client_assigned", c.lastName)).toMatchObject({ read: false });
  });

  it("says nothing to somebody who took the client on themselves", async () => {
    const chw = await person("community_health_worker");
    await admit(db, { workerId: chw.id, actorId: chw.id });
    expect(await feedOf(chw)).toEqual({ unread: 0, items: [] });
  });
});

describe("referrals from partners", () => {
  it("tells intake one has come in, until somebody picks it up", async () => {
    const intake = await staffWith(db, ["incoming_referrals.manage"]);
    const as = { as: await signIn(app, intake.email) };
    const chw = await person("community_health_worker");
    const link = await admin.as.post("/api/partner-links", { partnerName: "Harbor Shelter", sourceType: "clinic" });
    expect(link.status, JSON.stringify(link.body)).toBe(201);
    const sent = await client(app).post(`/api/partner-referrals/${link.body.token}`, {
      firstName: "Noor",
      lastName: "Bellweather",
      dateOfBirth: "1984-02-03",
      additionalNeeds: "Somewhere to stay",
      consent: true,
    });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);

    const told = await about(as, "referral_received", "Bellweather");
    expect(told).toMatchObject({ title: "New referral from Harbor Shelter", read: false });
    expect(await about(chw, "referral_received", "Bellweather")).toBeUndefined();

    const referralId = told!.href.split("/").pop();
    expect((await as.as.post(`/api/incoming-referrals/${referralId}/notes`, { body: "Called, left a message" })).status).toBeLessThan(300);
    expect(await about(as, "referral_received", "Bellweather")).toBeUndefined();
  });
});

describe("the list itself", () => {
  it("is nobody else's to read or to mark", async () => {
    expect((await client(app).get("/api/notifications")).status).toBe(401);
    expect((await client(app).post("/api/notifications/read")).status).toBe(401);

    const chw = await person("community_health_worker");
    const c = await caseOf(chw);
    const mine = await about(chw, "client_assigned", c.lastName);
    expect((await supervisor.as.post("/api/notifications/read", { ids: [mine!.id] })).status).toBe(200);
    expect(await feedOf(chw)).toMatchObject({ unread: 1 });

    const marked = await chw.as.post("/api/notifications/read");
    expect(marked.body).toMatchObject({ unread: 0, items: [{ id: mine!.id, read: true }] });
  });

  it("follows a permission taken away on the next look", async () => {
    const holder = await staffWith(db, ["feedback.manage"]);
    const as = { as: await signIn(app, holder.email) };
    const chw = await person("community_health_worker");
    await chw.as.post("/api/feedback", { category: "bug", subject: "Quokka button", description: "Nothing happens" });
    expect(await about(as, "feedback_submitted", "Quokka")).toBeDefined();
    await db.delete(userRoles).where(eq(userRoles.userId, holder.id));
    expect(await feedOf(as)).toEqual({ unread: 0, items: [] });
  });

  it("tells no deactivated account", async () => {
    const gone = await staffWith(db, ["feedback.manage"]);
    await db.update(users).set({ active: false }).where(eq(users.id, gone.id));
    const chw = await person("community_health_worker");
    await chw.as.post("/api/feedback", { category: "bug", subject: "Numbat menu", description: "Nothing happens" });
    await db.update(users).set({ active: true }).where(eq(users.id, gone.id));
    expect(await about({ as: await signIn(app, gone.email) }, "feedback_submitted", "Numbat")).toBeUndefined();
  });
});

describe("asking on a timer", () => {
  // Sessions end after 60 idle minutes. Moves this app's clock only.
  async function at(minutes: number, fn: () => Promise<void>) {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + minutes * 60_000 });
    try {
      await fn();
    } finally {
      vi.useRealTimers();
    }
  }

  it("doesn't keep an unattended session open", async () => {
    const chw = await person("community_health_worker");
    for (const minute of [20, 40, 59]) {
      await at(minute, async () => expect((await chw.as.get("/api/notifications")).status).toBe(200));
    }
    await at(61, async () => {
      expect((await chw.as.get("/api/notifications")).status).toBe(401);
      expect((await chw.as.get("/api/me")).status).toBe(401);
    });
  });

  it("never writes the session, so it can't bring back one that was signed out", async () => {
    const chw = await person("community_health_worker");
    const before = await db.select().from(sessions);
    const res = await chw.as.get("/api/notifications");
    expect(res.status).toBe(200);
    expect(res.headers["set-cookie"]).toBeUndefined();
    const after = await db.select().from(sessions);
    expect(after).toEqual(before);
  });
});
