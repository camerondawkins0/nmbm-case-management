import { alias } from "drizzle-orm/pg-core";
import type { Db } from "@nmbm/db";
import { permissions, rolePermissions, roles, userPermissionGrants, userRoles, users } from "@nmbm/db";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  extraState,
  PERMISSION_INFO,
  RESTRICTION_PERMISSIONS,
  todayInOrg,
  type Permission,
  type PermissionExtraCreate,
} from "@nmbm/shared";
import { conflict, forbidden, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { extraApplies, getPermissions } from "../../plugins/authorize.js";
import { assertNotLockedOut } from "./permissions.js";

// Extra permissions for one person, on top of their roles (migration
// 0041). Grant-only; each with a reason and an optional last day; every
// change in the audit log; shown on the Staff page beside their roles
// and on the Permissions page beside the role it goes beyond.

const grantedBy = alias(users, "granted_by");
const revokedBy = alias(users, "revoked_by");

// Every extra ever given, newest first per person: the current ones, the
// ones whose last day has passed and the removed ones, so the Staff page
// can show what somebody could do and when without the audit log.
export async function listExtras(db: Db, today = todayInOrg()) {
  const rows = await db
    .select({
      id: userPermissionGrants.id,
      userId: userPermissionGrants.userId,
      permission: permissions.code,
      reason: userPermissionGrants.reason,
      expiresOn: userPermissionGrants.expiresOn,
      grantedAt: userPermissionGrants.grantedAt,
      grantedByName: grantedBy.displayName,
      revokedAt: userPermissionGrants.revokedAt,
      revokedByName: revokedBy.displayName,
      revokeReason: userPermissionGrants.revokeReason,
    })
    .from(userPermissionGrants)
    .innerJoin(permissions, eq(permissions.id, userPermissionGrants.permissionId))
    .innerJoin(grantedBy, eq(grantedBy.id, userPermissionGrants.grantedById))
    .leftJoin(revokedBy, eq(revokedBy.id, userPermissionGrants.revokedById))
    .orderBy(sql`${userPermissionGrants.grantedAt} desc`);
  return rows.map((r) => ({
    ...r,
    permission: r.permission as Permission,
    label: PERMISSION_INFO[r.permission as Permission]?.label ?? r.permission,
    state: extraState(r, today),
  }));
}

// What each person's roles give them, for the Staff page to offer only
// what an extra would add, and to say so when it's already theirs.
export async function rolePermissionsByUser(db: Db) {
  const rows = await db
    .selectDistinct({ userId: userRoles.userId, code: permissions.code })
    .from(userRoles)
    .innerJoin(roles, and(eq(roles.id, userRoles.roleId), eq(roles.active, true)))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId));
  const byUser = new Map<string, Permission[]>();
  for (const r of rows) byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r.code as Permission]);
  return byUser;
}

// The extras that apply today, with who holds them and their roles, for
// the Permissions page: next to each role, who in it can do more than it
// says; and one list of everybody's, soonest to end first, to review.
export async function currentExtrasForGrid(db: Db, today = todayInOrg()) {
  const rows = await db
    .select({
      id: userPermissionGrants.id,
      userId: users.id,
      displayName: users.displayName,
      email: users.email,
      permission: permissions.code,
      reason: userPermissionGrants.reason,
      expiresOn: userPermissionGrants.expiresOn,
      grantedAt: userPermissionGrants.grantedAt,
      grantedByName: grantedBy.displayName,
      roles: sql<string[]>`coalesce((
        select array_agg(r.code order by r.label) from user_roles ur
        join roles r on r.id = ur.role_id and r.active
        where ur.user_id = "users"."id"
      ), '{}')`,
    })
    .from(userPermissionGrants)
    .innerJoin(users, eq(users.id, userPermissionGrants.userId))
    .innerJoin(permissions, eq(permissions.id, userPermissionGrants.permissionId))
    .innerJoin(grantedBy, eq(grantedBy.id, userPermissionGrants.grantedById))
    // A deactivated account can't sign in, so its extras do nothing
    // today; they're still on the Staff page.
    .where(and(eq(users.active, true), extraApplies(today)))
    .orderBy(sql`${userPermissionGrants.expiresOn} asc nulls last`, asc(users.displayName));
  return rows.map((r) => ({ ...r, permission: r.permission as Permission }));
}

// The same rule as giving a role (assertActorHoldsRole): nobody hands out
// what they can't do themselves, except whoever can change permissions,
// who could give it to a whole role anyway. A restriction is a check on
// somebody, not access, so anyone managing staff may add one.
async function assertActorMayGive(db: Db, actorId: string, permission: Permission) {
  if (RESTRICTION_PERMISSIONS.includes(permission)) return;
  const held = await getPermissions(db, actorId);
  if (held.has("admin.roles.manage") || held.has(permission)) return;
  throw forbidden(`You can't "${PERMISSION_INFO[permission].label.toLowerCase()}" yourself, so you can't give it to anyone. Ask someone who can.`);
}

export async function grantExtra(db: Db, userId: string, input: PermissionExtraCreate, actorId: string) {
  const permission = input.permission;
  const label = PERMISSION_INFO[permission].label;
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw notFound("User not found");
  // Somebody else decides. An extra is access beyond a role, so the
  // person who gets it is never the only one who looked at it.
  if (userId === actorId) throw forbidden("Someone else has to give you an extra permission");
  if (!user.active) throw conflict("That account is deactivated. Reactivate it first");
  await assertActorMayGive(db, actorId, permission);

  const today = todayInOrg();
  if (input.expiresOn && input.expiresOn < today) throw unprocessable("The last day can't be in the past");

  // Already theirs through a role: an extra would say nothing, and would
  // quietly keep the permission if the role later lost it.
  const fromRoles = (await rolePermissionsByUser(db)).get(userId) ?? [];
  if (fromRoles.includes(permission)) {
    throw conflict(`${user.displayName} already has "${label}" through their role`);
  }

  const [permissionRow] = await db.select().from(permissions).where(eq(permissions.code, permission));
  if (!permissionRow) throw notFound("Permission not found");

  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    // One change to a person's extras at a time, so two people giving
    // the same one at once get a clear answer, not a duplicate-key error.
    await tx.execute(sql`select 1 from users where id = ${userId} for update`);
    // Giving it again (a new last day, a new reason) closes the standing
    // one. Both rows stay, so the trail shows each decision.
    const [standing] = await tx
      .update(userPermissionGrants)
      .set({ revokedAt: new Date(), revokedById: actorId, revokeReason: "Given again" })
      .where(
        and(
          eq(userPermissionGrants.userId, userId),
          eq(userPermissionGrants.permissionId, permissionRow.id),
          isNull(userPermissionGrants.revokedAt),
        ),
      )
      .returning();
    const [row] = await tx
      .insert(userPermissionGrants)
      .values({ userId, permissionId: permissionRow.id, reason: input.reason, expiresOn: input.expiresOn ?? null, grantedById: actorId })
      .returning();
    // A new last day on a standing extra that keeps the app administrable
    // can leave nobody once it runs out.
    await assertNotLockedOut(tx);
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "user.permission_extra_granted",
      entityType: "user",
      entityId: userId,
      detail:
        `${label} given to ${user.email} as an extra, ` +
        `${input.expiresOn ? `through ${input.expiresOn}` : "with no end date"}` +
        `${standing ? ` (replacing the one given ${standing.grantedAt.toISOString().slice(0, 10)})` : ""}` +
        `. Reason: ${input.reason}`,
    });
    return { ...row, permission, label, state: extraState(row, today) };
  });
}

export async function revokeExtra(db: Db, grantId: string, reason: string | null | undefined, actorId: string) {
  const [grant] = await db
    .select({ id: userPermissionGrants.id, userId: userPermissionGrants.userId, revokedAt: userPermissionGrants.revokedAt, permission: permissions.code, email: users.email })
    .from(userPermissionGrants)
    .innerJoin(permissions, eq(permissions.id, userPermissionGrants.permissionId))
    .innerJoin(users, eq(users.id, userPermissionGrants.userId))
    .where(eq(userPermissionGrants.id, grantId));
  if (!grant) throw notFound("Extra permission not found");
  if (grant.revokedAt) throw conflict("That extra permission has already been removed");
  const label = PERMISSION_INFO[grant.permission as Permission]?.label ?? grant.permission;

  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const [row] = await tx
      .update(userPermissionGrants)
      .set({ revokedAt: new Date(), revokedById: actorId, revokeReason: reason ?? null })
      // Removed once: a second click at the same moment finds nothing.
      .where(and(eq(userPermissionGrants.id, grantId), isNull(userPermissionGrants.revokedAt)))
      .returning();
    if (!row) throw conflict("That extra permission has already been removed");
    await assertNotLockedOut(tx);
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "user.permission_extra_removed",
      entityType: "user",
      entityId: grant.userId,
      detail: `${label} (extra) taken from ${grant.email}${reason ? `. Reason: ${reason}` : ""}`,
    });
    return { id: row.id, revoked: true };
  });
}

// Reactivating hands back whatever extras still apply, so it's held to
// the same rule as giving them.
export async function assertActorMayRestoreExtras(db: Db, actorId: string, userId: string) {
  const live = await db
    .select({ code: permissions.code })
    .from(userPermissionGrants)
    .innerJoin(permissions, eq(permissions.id, userPermissionGrants.permissionId))
    .where(and(eq(userPermissionGrants.userId, userId), extraApplies()));
  for (const { code } of live) await assertActorMayGive(db, actorId, code as Permission);
}
