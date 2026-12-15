import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { auditLog, userPermissionGrants, users } from "@nmbm/db";
import { and, eq, inArray } from "drizzle-orm";
import { addDays, todayInOrg, type Permission } from "@nmbm/shared";
import { startApp, signIn, type Client } from "./support/app.js";
import { staff, staffWith, admit } from "./support/fixtures.js";

// Extra permissions for one person on top of their roles (Cameron,
// 2026-12-15): grant-only, a reason each, an optional last day, audited,
// and counted by every check that asks what somebody can do. Checked as
// the person given one, the person giving it, and the administrators,
// since a rule like this is invisible from one signed-in session.

let app: FastifyInstance;
let db: Db;
let admin: Client;
let adminId: string;
let directorId: string;

// People made here who can manage staff are deactivated at the end, as
// in roles.test.ts: left active, they'd count toward the lockout guard
// in the files after this one.
const toDeactivate: string[] = [];

beforeAll(async () => {
  ({ app, db } = await startApp());
  const a = await staff(db, "system_administrator");
  adminId = a.id;
  admin = await signIn(app, a.email);
  directorId = (await staff(db, "clinical_director")).id;
});
afterAll(async () => {
  if (toDeactivate.length > 0) await db.update(users).set({ active: false }).where(inArray(users.id, toDeactivate));
  await app?.close();
});

const today = () => todayInOrg();
const give = (userId: string, permission: Permission, body: Record<string, unknown> = {}, as: Client = admin) =>
  as.post(`/api/admin/users/${userId}/permission-extras`, { permission, reason: "Covering intake while Sam is out", ...body });
const take = (grantId: string, reason?: string, as: Client = admin) =>
  as.post(`/api/admin/permission-extras/${grantId}/revoke`, reason ? { reason } : {});
type Listed = { id: string; extras: { id: string; permission: string; state: string; reason: string; revokeReason: string | null }[]; rolePermissions: string[] };
const listed = async (userId: string) => ((await admin.get("/api/admin/users")).body as Listed[]).find((u) => u.id === userId)!;

// A case worker who sees their own clients and keeps details current,
// with neither restricted detail: the person extras are for.
async function worker() {
  const user = await staffWith(db, ["participants.read.own", "notes.write", "participants.update"]);
  return { user, as: await signIn(app, user.email) };
}

describe("who gives them", () => {
  it("is whoever can manage staff, and never the person themselves", async () => {
    const { user, as } = await worker();
    expect((await give(user.id, "participants.external_id.view", {}, as)).status).toBe(403);
    const director = await signIn(app, (await db.select().from(users).where(eq(users.id, directorId)))[0].email);
    expect((await give(user.id, "participants.external_id.view", {}, director)).status).toBe(403);

    const self = await give(adminId, "reports.identified");
    expect(self.status).toBe(403);
    expect(self.body.message).toMatch(/Someone else/);
  });

  it("can't hand out what they can't do themselves, except a check on somebody", async () => {
    const manager = await staffWith(db, ["admin.users.manage", "participants.read.all"]);
    toDeactivate.push(manager.id);
    const as = await signIn(app, manager.email);
    const { user } = await worker();

    const refused = await give(user.id, "records.export", {}, as);
    expect(refused.status).toBe(403);
    expect(refused.body.message).toMatch(/you can't give it to anyone/);
    expect((await give(user.id, "participants.read.all", {}, as)).status).toBe(201);
    // A restriction adds a check rather than access.
    expect((await give(user.id, "notes.reviewed_clinically", {}, as)).status).toBe(201);
  });

  it("needs a reason, a real permission, and a last day that isn't past", async () => {
    const { user } = await worker();
    expect((await give(user.id, "participants.external_id.view", { reason: "" })).status).toBe(400);
    expect((await give(user.id, "participants.external_id.view", { reason: "  " })).status).toBe(400);
    expect((await give(user.id, "made.up" as Permission)).status).toBe(400);
    const past = await give(user.id, "participants.external_id.view", { expiresOn: addDays(today(), -1) });
    expect(past.status).toBe(422);
    expect((await give(user.id, "participants.external_id.view", { expiresOn: today() })).status).toBe(201);
  });

  it("refuses what their role already gives, and a deactivated account", async () => {
    const { user } = await worker();
    const already = await give(user.id, "notes.write");
    expect(already.status).toBe(409);
    expect(already.body.message).toMatch(/through their role/);

    const gone = await staff(db, "community_health_worker");
    await db.update(users).set({ active: false }).where(eq(users.id, gone.id));
    const deactivated = await give(gone.id, "admin.settings.manage");
    expect(deactivated.status).toBe(409);
    expect(deactivated.body.message).toMatch(/deactivated/);
    expect((await give("00000000-0000-0000-0000-000000000000", "participants.external_id.view")).status).toBe(404);
  });
});

describe("what an extra does", () => {
  it("applies on the next request, and stops on the one after it's removed", async () => {
    const { user, as } = await worker();
    const p = await admit(db, { workerId: user.id, actorId: directorId });
    const director = await signIn(app, (await db.select().from(users).where(eq(users.id, directorId)))[0].email);
    expect((await director.patch(`/api/participants/${p.participantId}/details`, { externalId: "EXT-EXTRA" })).status).toBe(200);

    const before = (await as.get(`/api/participants/${p.participantId}`)).body;
    expect(before).not.toHaveProperty("externalId");

    const given = await give(user.id, "participants.external_id.view");
    expect(given.status).toBe(201);
    expect((await as.get(`/api/participants/${p.participantId}`)).body.externalId).toBe("EXT-EXTRA");
    expect(((await as.get("/api/me")).body.permissions as string[])).toContain("participants.external_id.view");

    expect((await take(given.body.id, "Back to normal duties")).status).toBe(200);
    expect((await as.get(`/api/participants/${p.participantId}`)).body).not.toHaveProperty("externalId");
  });

  it("opens a route the role doesn't", async () => {
    const { user, as } = await worker();
    expect((await as.get("/api/incoming-referrals")).status).toBe(403);
    await give(user.id, "incoming_referrals.manage");
    expect((await as.get("/api/incoming-referrals")).status).toBe(200);
  });

  it("stops counting after its last day, without anybody changing it", async () => {
    const { user, as } = await worker();
    const given = await give(user.id, "incoming_referrals.manage", { expiresOn: today() });
    expect((await as.get("/api/incoming-referrals")).status).toBe(200);
    expect((await listed(user.id)).extras[0].state).toBe("current");

    // Its last day passing, as the database will see it tomorrow.
    await db.update(userPermissionGrants).set({ expiresOn: addDays(today(), -1) }).where(eq(userPermissionGrants.id, given.body.id));
    expect((await as.get("/api/incoming-referrals")).status).toBe(403);
    expect((await listed(user.id)).extras[0].state).toBe("ended");
    const grid = (await admin.get("/api/admin/permissions")).body as { extras: { id: string }[] };
    expect(grid.extras.map((e) => e.id)).not.toContain(given.body.id);
  });

  it("lets somebody hold a caseload, and only while it applies", async () => {
    const reader = await staffWith(db, ["participants.read.own"]);
    const offered = async () =>
      ((await admin.get("/api/participants/assignable-workers")).body as { id: string }[]).map((w) => w.id);
    expect(await offered()).not.toContain(reader.id);
    const given = await give(reader.id, "notes.write");
    expect(await offered()).toContain(reader.id);
    await db.update(userPermissionGrants).set({ expiresOn: addDays(today(), -1) }).where(eq(userPermissionGrants.id, given.body.id));
    expect(await offered()).not.toContain(reader.id);
  });

  it("marks notes as by clinical staff while it applies, and the notes keep their mark after", async () => {
    const { user, as } = await worker();
    const ids = await admit(db, { workerId: user.id, actorId: directorId });
    const note = (body: string) => as.post("/api/notes", { ...ids, contactResult: "contacted", body });

    const before = await note("Before.");
    expect(before.body.note.authorClinical).toBe(false);
    const given = await give(user.id, "notes.clinical_staff");
    const during = await note("During.");
    expect(during.body.note.authorClinical).toBe(true);
    await take(given.body.id);
    const after = await note("After.");
    expect(after.body.note.authorClinical).toBe(false);

    const marks = Object.fromEntries(
      ((await as.get(`/api/participants/${ids.participantId}`)).body.notes as { id: string; authorClinical: boolean }[]).map((n) => [n.id, n.authorClinical]),
    );
    expect([marks[before.body.note.id], marks[during.body.note.id], marks[after.body.note.id]]).toEqual([false, true, false]);
  });
});

describe("note templates for clinical staff", () => {
  it("are offered to somebody whose clinical staff mark is an extra, and only while it applies", async () => {
    const { user, as } = await worker();
    const t = await admin.post("/api/admin/note-templates", { name: `Clinical only ${Date.now()}`, body: "Session.", clinicalStaffOnly: true });
    expect(t.status).toBe(201);
    const offered = async () => ((await as.get("/api/note-templates")).body as { id: string }[]).some((x) => x.id === t.body.id);
    expect(await offered()).toBe(false);
    const given = await give(user.id, "notes.clinical_staff");
    expect(await offered()).toBe(true);
    await take(given.body.id);
    expect(await offered()).toBe(false);
  });
});

describe("the record of them", () => {
  it("gives again by closing the standing one, keeping both", async () => {
    const { user } = await worker();
    const first = await give(user.id, "participants.prior_auth.view", { expiresOn: addDays(today(), 7) });
    const second = await give(user.id, "participants.prior_auth.view", { expiresOn: addDays(today(), 30), reason: "Extended for the audit" });
    expect(second.status).toBe(201);
    const rows = await db.select().from(userPermissionGrants).where(eq(userPermissionGrants.userId, user.id));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === first.body.id)).toMatchObject({ revokedById: adminId, revokeReason: "Given again" });
    expect(rows.find((r) => r.id === second.body.id)).toMatchObject({ revokedAt: null, reason: "Extended for the audit" });
    const states = (await listed(user.id)).extras.map((e) => [e.id, e.state]);
    expect(states).toEqual([[second.body.id, "current"], [first.body.id, "removed"]]);
  });

  it("removes once, keeps the row, and logs both with who and why", async () => {
    const { user } = await worker();
    const given = await give(user.id, "reports.run", { reason: "Monthly numbers for the board" });
    expect((await take(given.body.id, "Board report handed back")).status).toBe(200);
    expect((await take(given.body.id)).status).toBe(409);
    const [row] = await db.select().from(userPermissionGrants).where(eq(userPermissionGrants.id, given.body.id));
    expect(row).toMatchObject({ revokedById: adminId, revokeReason: "Board report handed back" });

    const lines = await db
      .select({ action: auditLog.action, actor: auditLog.actorUserId, detail: auditLog.detail })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, user.id), inArray(auditLog.action, ["user.permission_extra_granted", "user.permission_extra_removed"])));
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.actor === adminId)).toBe(true);
    expect(lines.find((l) => l.action === "user.permission_extra_granted")!.detail).toMatch(/Build reports given to .* with no end date\. Reason: Monthly numbers for the board/);
    expect(lines.find((l) => l.action === "user.permission_extra_removed")!.detail).toMatch(/Build reports \(extra\) taken from .*Reason: Board report handed back/);
  });

  it("is never deleted by the database's own rules: removal needs who", async () => {
    const { user } = await worker();
    const given = await give(user.id, "reports.run");
    await expect(db.update(userPermissionGrants).set({ revokedAt: new Date() }).where(eq(userPermissionGrants.id, given.body.id))).rejects.toThrow();
    await expect(
      db.insert(userPermissionGrants).values({ userId: user.id, permissionId: (await db.select().from(userPermissionGrants).where(eq(userPermissionGrants.id, given.body.id)))[0].permissionId, reason: "dup", grantedById: adminId }),
    ).rejects.toThrow();
  });

  it("an unknown extra is not found", async () => {
    expect((await take("00000000-0000-0000-0000-000000000000")).status).toBe(404);
    expect((await take("not-an-id")).status).toBe(404);
  });
});

describe("where they're shown", () => {
  it("on the Staff page beside the roles, with what the roles give", async () => {
    const { user } = await worker();
    await give(user.id, "participants.external_id.view", { reason: "Matching IDs with the health plan" });
    const u = await listed(user.id);
    expect(u.rolePermissions.sort()).toEqual(["notes.write", "participants.read.own", "participants.update"]);
    expect(u.extras).toEqual([expect.objectContaining({ permission: "participants.external_id.view", state: "current", reason: "Matching IDs with the health plan" })]);
  });

  it("on the Permissions page, with each holder's roles, soonest to end first", async () => {
    const { user } = await worker();
    const later = await give(user.id, "reports.run", { expiresOn: addDays(today(), 60) });
    const sooner = await give(user.id, "participants.prior_auth.view", { expiresOn: addDays(today(), 1) });
    const grid = (await admin.get("/api/admin/permissions")).body as { extras: { id: string; userId: string; roles: string[]; permission: string }[] };
    const mine = grid.extras.filter((e) => e.userId === user.id);
    expect(mine.map((e) => e.id)).toEqual([sooner.body.id, later.body.id]);
    expect(mine[0].roles).toHaveLength(1);
  });
});

describe("keeping the app administrable", () => {
  it("counts an extra with no end date as somebody who can still change permissions, and not one that runs out", async () => {
    const holder = await staff(db, null);
    const asHolder = await signIn(app, holder.email);
    toDeactivate.push(holder.id);
    const ending = await give(holder.id, "admin.roles.manage", { expiresOn: addDays(today(), 30) });
    expect(ending.status).toBe(201);
    const takeFromAdmins = () => asHolder.put("/api/admin/roles/system_administrator/permissions/admin.roles.manage", { granted: false });
    let standingId: string | undefined;
    try {
      // Only an extra that runs out next month: taking it from the
      // administrators would leave nobody then.
      expect((await takeFromAdmins()).status).toBe(409);

      const standing = await give(holder.id, "admin.roles.manage", { expiresOn: null });
      expect(standing.status).toBe(201);
      standingId = standing.body.id;
      expect((await takeFromAdmins()).status).toBe(200);
      // Now the last holder, so removing it is refused.
      const last = await take(standing.body.id);
      expect(last.status).toBe(409);
      expect(last.body.message).toMatch(/change permissions/);
    } finally {
      // Back as it was whatever happened above, so a failure here can't
      // leave the files after this one without administrators.
      expect((await asHolder.put("/api/admin/roles/system_administrator/permissions/admin.roles.manage", { granted: true })).status).toBe(200);
    }
    expect((await take(standingId!)).status).toBe(200);
  });

  it("holds reactivation to the same rule as giving: nothing you can't do", async () => {
    const manager = await staffWith(db, ["admin.users.manage", "participants.read.all"]);
    toDeactivate.push(manager.id);
    const as = await signIn(app, manager.email);
    // A role the manager could give, so only the extra stands in the way.
    const user = await staffWith(db, ["participants.read.all"]);
    await give(user.id, "records.export");
    await admin.post(`/api/admin/users/${user.id}/deactivate`);
    const refused = await as.post(`/api/admin/users/${user.id}/reactivate`);
    expect(refused.status).toBe(403);
    expect((await admin.post(`/api/admin/users/${user.id}/reactivate`)).status).toBe(200);
  });
});
