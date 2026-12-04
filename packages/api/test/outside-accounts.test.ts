import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, roles, userRoles, users } from "@nmbm/db";
import { eq } from "drizzle-orm";
import { OUTSIDE_ACCOUNT_PERMISSIONS, type Role } from "@nmbm/shared";
import { startApp, signIn, sessionCookie, type Client } from "./support/app.js";
import { admit, staff, unique } from "./support/fixtures.js";
import { getPermissions } from "../src/plugins/authorize.js";

// The Google round trip, with Google stood in for: the token exchange
// answers with a dummy token, and "verifying" it hands back whatever
// payload the test set. Everything after that is the real callback.
const google = vi.hoisted(() => ({ payload: null as null | Record<string, unknown> }));
vi.mock("google-auth-library", () => ({
  OAuth2Client: class {
    async verifyIdToken() {
      return { getPayload: () => google.payload };
    }
  },
}));

let app: FastifyInstance;
let db: Db;
let admin: Client;
let adminId: string;

beforeAll(async () => {
  ({ app, db } = await startApp());
  const a = await staff(db, "system_administrator");
  adminId = a.id;
  admin = await signIn(app, a.email);
});
afterAll(async () => app?.close());
afterEach(() => {
  vi.unstubAllGlobals();
  google.payload = null;
});

const gmail = (prefix = "maint") => `${unique(prefix)}@gmail.com`;
const allow = (email: string, as: Client = admin) =>
  as.post("/api/admin/outside-accounts", { email, note: "Developer, looks after the system" });
const list = async () =>
  (await admin.get("/api/admin/outside-accounts")).body as { id: string; email: string; revokedAt: string | null; signedIn: boolean }[];

// An outside account that has signed in before, holding these roles.
async function outsider(roleCodes: Role[]) {
  const email = gmail();
  expect((await allow(email)).status).toBe(201);
  const [user] = await db.insert(users).values({ email, displayName: "Out Sider" }).returning();
  for (const code of roleCodes) {
    const [role] = await db.select().from(roles).where(eq(roles.code, code));
    await db.insert(userRoles).values({ userId: user.id, roleId: role.id });
  }
  return { user, client: await signIn(app, email) };
}

async function googleSignIn(payload: Record<string, unknown>, query = "") {
  const start = await app.inject({ method: "GET", url: `/auth/google/login${query}` });
  const cookie = sessionCookie(start.headers["set-cookie"])!;
  const state = new URL(String(start.headers.location)).searchParams.get("state")!;
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ id_token: "stand-in" }), { status: 200 }));
  google.payload = payload;
  const res = await app.inject({
    method: "GET",
    url: `/auth/google/callback?code=c&state=${encodeURIComponent(state)}`,
    headers: { cookie },
  });
  return { location: String(res.headers.location ?? ""), cookie: sessionCookie(res.headers["set-cookie"]) };
}

describe("the outside list", () => {
  it("is kept by whoever manages staff, and nobody else", async () => {
    const worker = await signIn(app, (await staff(db, "community_health_worker")).email);
    expect((await worker.get("/api/admin/outside-accounts")).status).toBe(403);
    expect((await allow(gmail(), worker)).status).toBe(403);
  });

  it("takes exact addresses, lower-cased, once each", async () => {
    const handle = unique("Dev.Person");
    const res = await allow(`${handle}@GMail.com`);
    expect(res.status).toBe(201);
    expect(res.body.email).toBe(`${handle.toLowerCase()}@gmail.com`);
    expect((await allow(`${handle}@gmail.com`)).status).toBe(409);

    expect((await admin.post("/api/admin/outside-accounts", { email: gmail() })).status).toBe(400);
  });

  it("is audited, and a removed address can be allowed again", async () => {
    const email = gmail();
    const made = await allow(email);
    const revoke = await admin.post(`/api/admin/outside-accounts/${made.body.id}/revoke`);
    expect(revoke.status).toBe(200);
    expect((await admin.post(`/api/admin/outside-accounts/${made.body.id}/revoke`)).status).toBe(409);
    const trail = await db.select().from(auditLog).where(eq(auditLog.entityId, made.body.id));
    expect(trail.map((e) => e.action).sort()).toEqual(["outside_account.added", "outside_account.revoked"]);
    expect(trail.every((e) => e.actorUserId === adminId)).toBe(true);
    expect((await allow(email)).status).toBe(201);
  });
});

describe("signing in from outside", () => {
  it("lets in a listed address that Google has verified, and no other", async () => {
    const listed = gmail();
    await allow(listed);
    const ok = await googleSignIn({ email: listed, email_verified: true, name: "Listed Dev" });
    expect(ok.location).toBe("/");
    const [user] = await db.select().from(users).where(eq(users.email, listed));
    expect(user.displayName).toBe("Listed Dev");
    expect((await list()).find((a) => a.email === listed)?.signedIn).toBe(true);

    expect((await googleSignIn({ email: gmail("stranger"), email_verified: true })).location).toBe("/login?error=wrong_domain");
    expect((await googleSignIn({ email: listed, email_verified: false })).location).toBe("/login?error=unverified");
    // Another Workspace's account with the same local part is somebody else.
    expect((await googleSignIn({ email: listed.replace("gmail.com", "other.example"), email_verified: true, hd: "other.example" })).location)
      .toBe("/login?error=wrong_domain");
  });

  it("refuses an address once it's removed from the list", async () => {
    const email = gmail();
    const made = await allow(email);
    await admin.post(`/api/admin/outside-accounts/${made.body.id}/revoke`);
    expect((await googleSignIn({ email, email_verified: true })).location).toBe("/login?error=wrong_domain");
  });

  it("still lets staff in through the Workspace domain", async () => {
    const email = `${unique("staffer")}@nmbm.example.org`;
    expect((await googleSignIn({ email, email_verified: true, hd: "nmbm.example.org" })).location).toBe("/");
  });

  // Kept for an External audience; the login page doesn't offer it while
  // sign-in stays Internal.
  it("leaves out the domain hint only when asked to", async () => {
    const plain = await app.inject({ method: "GET", url: "/auth/google/login" });
    expect(new URL(String(plain.headers.location)).searchParams.get("hd")).toBe("nmbm.example.org");
    const outside = await app.inject({ method: "GET", url: "/auth/google/login?outside=1" });
    expect(new URL(String(outside.headers.location)).searchParams.get("hd")).toBeNull();
  });

  it("gets the roles an administrator added them with before their first sign-in", async () => {
    const email = gmail();
    // Not on the list: like any other outside address, can't be added.
    expect((await admin.post("/api/admin/staff-invites", { email, roleCodes: ["outside_maintainer"] })).status).toBe(409);
    await allow(email);
    expect((await admin.post("/api/admin/staff-invites", { email, roleCodes: ["outside_maintainer"] })).status).toBe(201);
    const { cookie } = await googleSignIn({ email, email_verified: true });
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie: cookie! } });
    expect(me.json().roles.map((r: { code: string }) => r.code)).toEqual(["outside_maintainer"]);
  });
});

describe("what an outside account can do", () => {
  it("the Outside Maintainer role: feedback, forms, permissions and the audit log", async () => {
    const { client } = await outsider(["outside_maintainer"]);
    const me = await client.get("/api/me");
    expect(me.body.permissions.sort()).toEqual([...OUTSIDE_ACCOUNT_PERMISSIONS].sort());
    expect((await client.get("/api/feedback")).status).toBe(200);
    expect((await client.get("/api/assessment-forms")).status).toBe(200);
    expect((await client.get("/api/admin/permissions")).status).toBe(200);
    expect((await client.get("/api/admin/audit")).status).toBe(200);
  });

  // The server's cap, not the role's contents, is what keeps clients out.
  it("never reaches a client, staff or settings, even holding System Administrator", async () => {
    const { client } = await outsider(["system_administrator", "clinical_director"]);
    const me = await client.get("/api/me");
    expect(me.body.permissions.every((p: string) => (OUTSIDE_ACCOUNT_PERMISSIONS as string[]).includes(p))).toBe(true);

    const worker = await staff(db, "community_health_worker");
    const { participantId } = await admit(db, { workerId: worker.id, actorId: adminId });
    for (const url of [
      "/api/participants",
      `/api/participants/${participantId}`,
      "/api/participants/search?q=a",
      "/api/dashboard",
      "/api/programs",
      "/api/incoming-referrals",
      "/api/reports/subjects",
      "/api/housing/overview",
      "/api/admin/users",
      "/api/admin/outside-accounts",
      "/api/admin/settings",
    ]) {
      expect((await client.get(url)).status, url).toBe(403);
    }
    expect((await client.post("/api/admin/outside-accounts", { email: gmail(), note: "a friend" })).status).toBe(403);
  });

  it("can't widen its own way past the cap from the Permissions page", async () => {
    const custom = await admin.post("/api/admin/roles", { label: unique("Maintainer plus ") });
    const { user, client } = await outsider(["outside_maintainer"]);
    await db.insert(userRoles).values({ userId: user.id, roleId: (await db.select().from(roles).where(eq(roles.code, custom.body.code)))[0].id });

    // It may change permissions — that's the job — including on a role it holds.
    const widen = await client.put(`/api/admin/roles/${custom.body.code}/permissions/participants.read.all`, { granted: true });
    expect(widen.status).toBe(200);
    expect((await client.get("/api/participants")).status).toBe(403);
    expect((await client.get("/api/me")).body.permissions).not.toContain("participants.read.all");
  });

  it("is signed out on its next request once removed from the list", async () => {
    const { user, client } = await outsider(["outside_maintainer"]);
    expect((await client.get("/api/admin/permissions")).status).toBe(200);
    const entry = (await list()).find((a) => a.email === user.email)!;
    await admin.post(`/api/admin/outside-accounts/${entry.id}/revoke`);
    expect((await client.get("/api/admin/permissions")).status).toBe(401);
    expect((await client.get("/api/me")).status).toBe(401);
    // And holds nothing anywhere else that asks, behind the session check.
    expect((await getPermissions(db, user.id)).size).toBe(0);
  });

  // Sign-in kept to the Workspace: an NMBM account made for an outsider,
  // listed, is capped though it signs in like staff.
  it("caps an NMBM account on the list, which signs in through the Workspace as usual", async () => {
    const email = `${unique("contractor")}@nmbm.example.org`;
    expect((await allow(email)).status).toBe(201);
    expect((await admin.post("/api/admin/staff-invites", { email, roleCodes: ["system_administrator"] })).status).toBe(201);
    const { location, cookie } = await googleSignIn({ email, email_verified: true, hd: "nmbm.example.org" });
    expect(location).toBe("/");
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie: cookie! } });
    expect(me.json().permissions.every((p: string) => (OUTSIDE_ACCOUNT_PERMISSIONS as string[]).includes(p))).toBe(true);
    const participants = await app.inject({ method: "GET", url: "/api/participants", headers: { cookie: cookie! } });
    expect(participants.statusCode).toBe(403);

    // Removed from the list, it signs in and has nothing.
    const entry = (await list()).find((a) => a.email === email)!;
    await admin.post(`/api/admin/outside-accounts/${entry.id}/revoke`);
    expect((await app.inject({ method: "GET", url: "/api/me", headers: { cookie: cookie! } })).statusCode).toBe(401);
  });

  it("is shown as outside on the Staff page", async () => {
    const { user } = await outsider(["outside_maintainer"]);
    const listed = (await admin.get("/api/admin/users")).body.find((u: { id: string }) => u.id === user.id);
    expect(listed.outside).toBe(true);
    const own = (await admin.get("/api/admin/users")).body.find((u: { id: string }) => u.id === adminId);
    expect(own.outside).toBe(false);
  });

  // NMBM must never need someone outside to fix their own system.
  it("doesn't count toward keeping the app administrable", async () => {
    await outsider(["outside_maintainer"]);
    const res = await admin.put("/api/admin/roles/system_administrator/permissions/admin.roles.manage", { granted: false });
    if (res.status === 200) {
      await admin.put("/api/admin/roles/system_administrator/permissions/admin.roles.manage", { granted: true });
    }
    expect(res.status).toBe(409);
  });
});

describe("the audit log", () => {
  it("hides client details from a reader who can't see every client, and only those", async () => {
    const worker = await staff(db, "community_health_worker", unique("Worker "));
    const { participantId } = await admit(db, { workerId: worker.id, actorId: adminId });
    const { client } = await outsider(["outside_maintainer"]);

    const theirs = (await client.get("/api/admin/audit?limit=500")).body as {
      entityType: string;
      entityId: string | null;
      detail: string | null;
      redacted: boolean;
      action: string;
    }[];
    const admitted = theirs.filter((e) => e.action === "participant.admitted");
    expect(admitted.length).toBeGreaterThan(0);
    expect(admitted.every((e) => e.redacted && e.detail === null && e.entityId === null)).toBe(true);
    expect(theirs.some((e) => e.entityId === participantId)).toBe(false);
    expect(JSON.stringify(theirs)).not.toContain(worker.displayName);
    // The system's own entries are whole.
    const added = theirs.find((e) => e.action === "outside_account.added");
    expect(added?.redacted).toBe(false);
    expect(added?.detail).toMatch(/@gmail\.com/);

    const adminView = (await admin.get("/api/admin/audit?limit=500")).body as { entityId: string; detail: string; redacted: boolean }[];
    const mine = adminView.find((e) => e.entityId === participantId);
    expect(mine?.redacted).toBe(false);
    expect(mine?.detail).toContain(worker.displayName);
  });
});
