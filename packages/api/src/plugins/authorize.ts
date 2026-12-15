import type { FastifyRequest, FastifyReply } from "fastify";
import type { Db } from "@nmbm/db";
import { userRoles, rolePermissions, roles, permissions as permissionsTable, userPermissionGrants } from "@nmbm/db";
import { and, eq, gte, isNull, or, sql, type SQL } from "drizzle-orm";
import { todayInOrg, type Permission } from "@nmbm/shared";

// Computed from the caller's roles and extras at request time (not
// cached on the session), so a role change, a new extra, a removed one
// or one whose last day has passed takes effect on the next request
// rather than the next login.
export async function getPermissions(db: Db, userId: string, today = todayInOrg()): Promise<Set<Permission>> {
  const [fromRoles, extras] = await Promise.all([
    db
      .select({ code: permissionsTable.code })
      .from(userRoles)
      .innerJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
      .innerJoin(permissionsTable, eq(permissionsTable.id, rolePermissions.permissionId))
      // A retired role grants nothing, even to somebody still recorded as
      // holding it.
      .innerJoin(roles, and(eq(roles.id, userRoles.roleId), eq(roles.active, true)))
      .where(eq(userRoles.userId, userId)),
    db
      .select({ code: permissionsTable.code })
      .from(userPermissionGrants)
      .innerJoin(permissionsTable, eq(permissionsTable.id, userPermissionGrants.permissionId))
      .where(and(eq(userPermissionGrants.userId, userId), extraApplies(today))),
  ]);
  return new Set([...fromRoles, ...extras].map((g) => g.code as Permission));
}

// An extra counts until it's removed, through its last day.
export function extraApplies(today = todayInOrg()) {
  return and(
    isNull(userPermissionGrants.revokedAt),
    or(isNull(userPermissionGrants.expiresOn), gte(userPermissionGrants.expiresOn, today)),
  );
}

// The same rule as getPermissions, as a condition on a query over many
// people: whoever `userId` names holds one of `codes`, by an active role
// or an extra that applies today. Every question of the form "who can do
// X" goes through here, so an extra can't count on one screen and not
// on another.
//
// Written with its own aliases and the outer id passed in, never as a
// Drizzle column inside the subquery: see CLAUDE.md on bare "id".
//
// `standingOnly` counts only extras with no end date. The lockout guard
// uses it: an extra that runs out next week would otherwise satisfy
// "somebody can still manage staff" today and leave nobody next week,
// with no change anybody made to warn them.
export function holdsAnySql(userId: SQL, codes: Permission[], opts: { today?: string; standingOnly?: boolean } = {}): SQL {
  const today = opts.today ?? todayInOrg();
  const list = sql.join(codes.map((c) => sql`${c}`), sql`, `);
  const applies = opts.standingOnly
    ? sql`upg.expires_on is null`
    : sql`(upg.expires_on is null or upg.expires_on >= ${today}::date)`;
  return sql`(exists (
    select 1 from user_roles ur
    join roles r on r.id = ur.role_id and r.active
    join role_permissions rp on rp.role_id = ur.role_id
    join permissions p on p.id = rp.permission_id
    where ur.user_id = ${userId} and p.code in (${list})
  ) or exists (
    select 1 from user_permission_grants upg
    join permissions p on p.id = upg.permission_id
    where upg.user_id = ${userId} and upg.revoked_at is null and ${applies} and p.code in (${list})
  ))`;
}

// Every route carries authorize() or is explicitly listed as public —
// CLAUDE.md hard rule 2.
//
// Async with no `done` argument on purpose: Fastify treats a hook that
// declares `done` as callback-style and ignores the returned promise,
// so an async hook that also calls done() runs the handler before the
// permission check resolves.
export function authorize(code: Permission) {
  return authorizeAny([code]);
}

// For capabilities split across codes that differ only by scope:
// participants.read.own and participants.read.all are the same act of
// reading, and the service decides how much comes back. Requiring the
// exact code instead locks out anyone holding only the broader one — a
// Clinical Director with read.all but not read.own could not open the
// caseload screen at all.
export function authorizeAny(accepted: Permission[]) {
  return async function authorizeHook(request: FastifyRequest, reply: FastifyReply) {
    if (!request.currentUser) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const { db } = request.server;
    const codes = await getPermissions(db, request.currentUser.id);
    if (!accepted.some((code) => codes.has(code))) {
      return reply.code(403).send({ error: "forbidden", required: accepted.join(" or ") });
    }
  };
}

// The one place that says what "may read a participant record" means,
// so a new read route can't accidentally require only the narrow code.
export const CAN_READ_PARTICIPANTS: Permission[] = [
  "participants.read.own",
  "participants.read.all",
];
