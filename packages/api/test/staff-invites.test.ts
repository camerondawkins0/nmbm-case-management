import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, staffInvites, userRoles, users } from "@nmbm/db";
import { and, eq, sql } from "drizzle-orm";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, unique } from "./support/fixtures.js";
import { findOrProvisionUser } from "../src/modules/admin/invites.js";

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

const address = (prefix = "new") => `${unique(prefix)}@nmbm.example.org`;
const invite = (body: Record<string, unknown>, as: Client = admin) => as.post("/api/admin/staff-invites", body);
const pending = async (as: Client = admin) =>
  (await as.get("/api/admin/staff-invites")).body.invites as {
    id: string;
    email: string;
    displayName: string | null;
    roles: { code: string; label: string; retired: boolean }[];
  }[];
const devLogin = (email: string) =>
  app.inject({ method: "GET", url: `/auth/dev-login?email=${encodeURIComponent(email)}` });

describe("adding staff before they sign in", () => {
  it("is for whoever manages staff, and nobody else", async () => {
    const worker = await signIn(app, (await staff(db, "community_health_worker")).email);
    expect((await worker.get("/api/admin/staff-invites")).status).toBe(403);
    expect((await invite({ email: address(), roleCodes: ["community_health_worker"] }, worker)).status).toBe(403);
    expect((await app.inject({ method: "GET", url: "/api/admin/staff-invites" })).statusCode).toBe(401);
  });

  it("gives the chosen roles at the first sign-in, so there's no holding page", async () => {
    const email = address();
    const made = await invite({ email, displayName: "Dana New", roleCodes: ["program_manager", "community_health_worker"] });
    expect(made.status).toBe(201);
    expect((await pending()).find((i) => i.email === email)?.roles.map((r) => r.code).sort())
      .toEqual(["community_health_worker", "program_manager"]);

    const me = await (await signIn(app, email)).get("/api/me");
    expect(me.status).toBe(200);
    expect(me.body.roles.map((r: { code: string }) => r.code).sort()).toEqual(["community_health_worker", "program_manager"]);
    expect(me.body.permissions.length).toBeGreaterThan(0);

    // Used: an account on the page now, not an invite.
    expect((await pending()).some((i) => i.email === email)).toBe(false);
    const [row] = await db.select().from(staffInvites).where(eq(staffInvites.email, email));
    expect(row.acceptedAt).not.toBeNull();
    expect(row.acceptedUserId).toBe(me.body.id);

    // A second sign-in finds the account; nothing is given twice.
    await signIn(app, email);
    const [user] = await db.select().from(users).where(eq(users.email, email));
    expect(await db.select().from(userRoles).where(eq(userRoles.userId, user.id))).toHaveLength(2);
  });

  it("writes the invite, the account and each grant to the trail, grants under the admin who chose them", async () => {
    const email = address();
    const made = await invite({ email, roleCodes: ["intake_specialist"] });
    await signIn(app, email);
    const [user] = await db.select().from(users).where(eq(users.email, email));

    const created = await db.select().from(auditLog).where(eq(auditLog.entityId, made.body.id));
    expect(created.map((e) => e.action).sort()).toEqual(["staff_invite.accepted", "staff_invite.created"]);
    expect(created.find((e) => e.action === "staff_invite.created")?.actorUserId).toBe(adminId);

    const onUser = await db.select().from(auditLog).where(eq(auditLog.entityId, user.id));
    const grant = onUser.find((e) => e.action === "user.role_granted");
    expect(grant?.actorUserId).toBe(adminId);
    expect(grant?.detail).toMatch(/Intake/);
    expect(onUser.find((e) => e.action === "user.provisioned")?.detail).toMatch(/roles from the invite: Intake/);
  });

  it("matches the address without regard to case, and stores it lower-case", async () => {
    const handle = unique("Mixed.Case");
    const made = await invite({ email: `  ${handle}@NMBM.Example.org `, roleCodes: ["community_health_worker"] });
    expect(made.status).toBe(201);
    expect(made.body.email).toBe(`${handle.toLowerCase()}@nmbm.example.org`);

    // Google hands back the address as the account has it.
    const me = await (await signIn(app, `${handle.toUpperCase()}@nmbm.example.org`)).get("/api/me");
    expect(me.body.roles.map((r: { code: string }) => r.code)).toEqual(["community_health_worker"]);
  });

  it("takes only addresses on the Workspace domain, since no other can sign in", async () => {
    for (const email of [
      "someone@gmail.com",
      "someone@nmbm.example.org.evil.test",
      "someone@sub.nmbm.example.org",
    ]) {
      const res = await invite({ email, roleCodes: ["community_health_worker"] });
      expect(res.status, email).toBe(409);
      expect(res.body.message).toMatch(/Only nmbm\.example\.org addresses/);
    }
    expect((await invite({ email: "not an address", roleCodes: ["community_health_worker"] })).status).toBe(400);
    expect((await pending()).some((i) => i.email.startsWith("someone@"))).toBe(false);
  });

  it("refuses everyone while there's no Workspace domain to sign in with", async () => {
    const before = process.env.GOOGLE_WORKSPACE_DOMAIN;
    process.env.GOOGLE_WORKSPACE_DOMAIN = "";
    try {
      const res = await invite({ email: address(), roleCodes: ["community_health_worker"] });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/GOOGLE_WORKSPACE_DOMAIN/);
    } finally {
      process.env.GOOGLE_WORKSPACE_DOMAIN = before;
    }
  });

  it("needs a role, and only roles that exist and are in use", async () => {
    expect((await invite({ email: address(), roleCodes: [] })).status).toBe(400);
    expect((await invite({ email: address(), roleCodes: ["no_such_role"] })).status).toBe(404);
  });

  it("refuses an address that already has an account, whatever its case", async () => {
    // Stored as Google gave it, capitals and all.
    const [existing] = await db
      .insert(users)
      .values({ email: `${unique("Jane.Doe")}@nmbm.example.org`, displayName: "Jane Doe" })
      .returning();
    const res = await invite({ email: existing.email.toLowerCase(), roleCodes: ["program_manager"] });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already has an account/);
  });

  it("keeps one waiting invite per address, and a removed one doesn't block another", async () => {
    const email = address();
    const first = await invite({ email, roleCodes: ["community_health_worker"] });
    const again = await invite({ email, roleCodes: ["program_manager"] });
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/already has an invite waiting/);

    expect((await admin.post(`/api/admin/staff-invites/${first.body.id}/withdraw`)).status).toBe(200);
    expect((await invite({ email, roleCodes: ["program_manager"] })).status).toBe(201);
  });

  // The giving rule from the Staff page, applied before the person even
  // exists: managing staff is not a route to every permission there is.
  it("won't pre-assign a role with more than the person adding it has", async () => {
    const managerRow = await staffWith(db, ["admin.users.manage"]);
    const manager = await signIn(app, managerRow.email);
    const res = await invite({ email: address(), roleCodes: ["system_administrator"] }, manager);
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/can do things you can't/);

    // Nor slipped in by editing one made by somebody who could.
    const made = await invite({ email: address(), roleCodes: ["community_health_worker"] });
    const edit = await manager.patch(`/api/admin/staff-invites/${made.body.id}`, {
      roleCodes: ["community_health_worker", "system_administrator"],
    });
    expect(edit.status).toBe(403);
    expect((await pending()).find((i) => i.id === made.body.id)?.roles.map((r) => r.code))
      .toEqual(["community_health_worker"]);

    // Left active, they'd be a second holder of "manage staff", and the
    // lockout tests in permissions.test.ts count on there being none.
    expect((await admin.post(`/api/admin/users/${managerRow.id}/deactivate`)).status).toBe(200);
  });
});

describe("changing a waiting invite", () => {
  it("changes the roles, name and address, and the sign-in gets what it says now", async () => {
    const made = await invite({ email: address("typo"), roleCodes: ["community_health_worker", "intake_specialist"] });
    const fixed = address("fixed");
    const res = await admin.patch(`/api/admin/staff-invites/${made.body.id}`, {
      email: fixed,
      displayName: "Fixed Name",
      roleCodes: ["program_manager", "intake_specialist"],
    });
    expect(res.status).toBe(200);

    const listed = (await pending()).find((i) => i.id === made.body.id)!;
    expect(listed.email).toBe(fixed);
    expect(listed.displayName).toBe("Fixed Name");
    expect(listed.roles.map((r) => r.code).sort()).toEqual(["intake_specialist", "program_manager"]);

    const [trail] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, made.body.id), eq(auditLog.action, "staff_invite.updated")));
    expect(trail.detail).toMatch(/added Program Manager/);
    expect(trail.detail).toMatch(/removed Community Health Worker/);

    const me = await (await signIn(app, fixed)).get("/api/me");
    expect(me.body.roles.map((r: { code: string }) => r.code).sort()).toEqual(["intake_specialist", "program_manager"]);
    // Dev sign-in has no Google name to offer, so the one typed stands.
    expect(me.body.displayName).toBe("Fixed Name");
  });

  it("removing one means that address signs in with nothing given, and it stays in the trail", async () => {
    const email = address();
    const made = await invite({ email, roleCodes: ["program_manager"] });
    await admin.post(`/api/admin/staff-invites/${made.body.id}/withdraw`);

    expect((await pending()).some((i) => i.id === made.body.id)).toBe(false);
    const [row] = await db.select().from(staffInvites).where(eq(staffInvites.id, made.body.id));
    expect(row.withdrawnById).toBe(adminId);

    // Nothing to sign in to here; through Google it'd be a role-less account.
    expect((await devLogin(email)).statusCode).toBe(404);
    const { user } = await findOrProvisionUser(db, email, "Removed Person");
    expect(await db.select().from(userRoles).where(eq(userRoles.userId, user.id))).toHaveLength(0);

    expect((await admin.patch(`/api/admin/staff-invites/${made.body.id}`, { roleCodes: ["program_manager"] })).status).toBe(409);
    expect((await admin.post(`/api/admin/staff-invites/${made.body.id}/withdraw`)).status).toBe(409);
  });

  it("can't be changed once its address has signed in", async () => {
    const email = address();
    const made = await invite({ email, roleCodes: ["community_health_worker"] });
    await signIn(app, email);
    const res = await admin.patch(`/api/admin/staff-invites/${made.body.id}`, { roleCodes: ["program_manager"] });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/already signed in/);
  });

  it("answers an unknown or malformed id with a 404", async () => {
    expect((await admin.post("/api/admin/staff-invites/00000000-0000-0000-0000-000000000000/withdraw")).status).toBe(404);
    expect((await admin.patch("/api/admin/staff-invites/not-a-uuid", { displayName: "x" })).status).toBe(404);
  });

  it("gives nothing for a role retired after the invite was made", async () => {
    const role = (await admin.post("/api/admin/roles", { label: unique("Short-lived role ") })).body as { code: string };
    const email = address();
    await invite({ email, roleCodes: [role.code, "community_health_worker"] });
    // Waiting invites hold nothing, so they don't stop a role retiring.
    expect((await admin.post(`/api/admin/roles/${role.code}/retire`)).status).toBe(200);
    expect((await pending()).find((i) => i.email === email)?.roles.find((r) => r.code === role.code)?.retired).toBe(true);

    const me = await (await signIn(app, email)).get("/api/me");
    expect(me.body.roles.map((r: { code: string }) => r.code)).toEqual(["community_health_worker"]);
  });
});

describe("a first sign-in with no invite", () => {
  it("still makes a role-less account, as before", async () => {
    const email = `${unique("Walk.In")}@nmbm.example.org`;
    const { user, created } = await findOrProvisionUser(db, email, "Walk In");
    expect(created).toBe(true);
    expect(user.displayName).toBe("Walk In");
    expect(await db.select().from(userRoles).where(eq(userRoles.userId, user.id))).toHaveLength(0);
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, user.id), eq(auditLog.action, "user.provisioned")));
    expect(entry.detail).toMatch(/no role assigned/);

    // And the next sign-in finds it, in any case, rather than making another.
    const again = await findOrProvisionUser(db, email.toLowerCase(), "Walk In");
    expect(again.created).toBe(false);
    expect(again.user.id).toBe(user.id);
    const [{ count }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(sql`lower(${users.email}) = ${email.toLowerCase()}`);
    expect(count).toBe(1);
  });

  it("dev sign-in still refuses an address nobody added", async () => {
    expect((await devLogin(address("stranger"))).statusCode).toBe(404);
  });
});
