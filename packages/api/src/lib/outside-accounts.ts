import type { Db } from "@nmbm/db";
import { outsideAccounts, users } from "@nmbm/db";
import { and, eq, isNull, sql } from "drizzle-orm";

// People who aren't NMBM staff, by exact address (migration 0028): their
// own Google account, or an nmbm.org account NMBM gave them. Who counts
// as outside is decided by this list, not by the address's domain: a
// member of NMBM's Workspace whose address is on another domain NMBM own
// is still staff, an nmbm.org account given to an outsider is not, and
// an address that has ever been listed stays capped after it's removed.

// Read per call, as the auth plugin reads it at start-up: tests start
// servers with different environments in one process.
export function workspaceDomain() {
  const domain = process.env.GOOGLE_WORKSPACE_DOMAIN?.trim().toLowerCase();
  return domain || null;
}

// The open entry for an address, if it may sign in now.
export async function openOutsideEntry(db: Db, email: string) {
  const [entry] = await db
    .select()
    .from(outsideAccounts)
    .where(and(eq(outsideAccounts.email, email.trim().toLowerCase()), isNull(outsideAccounts.revokedAt)));
  return entry ?? null;
}

// For a signed-in account: whether it's an outside one, and if so
// whether it may still be used. Both in one round trip, because the
// auth plugin asks on every request.
export async function outsideStatus(db: Db, userId: string) {
  const [row] = await db
    .select({
      listed: sql<boolean>`exists (select 1 from ${outsideAccounts} oa where oa.email = lower("users"."email"))`,
      open: sql<boolean>`exists (select 1 from ${outsideAccounts} oa where oa.email = lower("users"."email") and oa.revoked_at is null)`,
    })
    .from(users)
    .where(eq(users.id, userId));
  return { outside: Boolean(row?.listed), allowed: Boolean(row?.open) };
}
