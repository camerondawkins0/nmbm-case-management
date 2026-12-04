import type { Db } from "@nmbm/db";
import { outsideAccounts, users } from "@nmbm/db";
import { desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { conflict, notFound } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { workspaceDomain } from "../../lib/outside-accounts.js";

// The outside allowlist (migration 0028): exact Google addresses outside
// NMBM's Workspace that may sign in. What they can do once in is capped
// in getPermissions; this only decides who gets to the door.

const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === "23505";

export async function listOutsideAccounts(db: Db) {
  const addedBy = alias(users, "added_by");
  const revokedBy = alias(users, "revoked_by");
  return db
    .select({
      id: outsideAccounts.id,
      email: outsideAccounts.email,
      note: outsideAccounts.note,
      createdAt: outsideAccounts.createdAt,
      createdByName: addedBy.displayName,
      revokedAt: outsideAccounts.revokedAt,
      revokedByName: revokedBy.displayName,
      // Whether the address has an account yet, so the page can say
      // they're waiting for a first sign-in.
      signedIn: sql<boolean>`exists (select 1 from ${users} u where lower(u.email) = "outside_accounts"."email")`,
    })
    .from(outsideAccounts)
    .innerJoin(addedBy, eq(addedBy.id, outsideAccounts.createdById))
    .leftJoin(revokedBy, eq(revokedBy.id, outsideAccounts.revokedById))
    .orderBy(sql`${outsideAccounts.revokedAt} is not null`, desc(outsideAccounts.createdAt));
}

export async function addOutsideAccount(db: Db, input: { email: string; note: string }, actorId: string) {
  // A staff address on this list would be capped to the outside
  // permissions and cut off when the entry is revoked — never what
  // anyone adding it meant.
  const domain = workspaceDomain();
  if (domain && input.email.split("@")[1] === domain) {
    throw conflict(`${input.email} is on NMBM's own domain. Staff sign in without being on this list.`);
  }
  try {
    return await db.transaction(async (raw) => {
      const tx = raw as unknown as Db;
      const [entry] = await tx
        .insert(outsideAccounts)
        .values({ email: input.email, note: input.note, createdById: actorId })
        .returning();
      await writeAudit(tx, {
        actorUserId: actorId,
        action: "outside_account.added",
        entityType: "outside_account",
        entityId: entry.id,
        detail: `${entry.email}: ${entry.note}`,
      });
      return { id: entry.id, email: entry.email };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw conflict("That address is already on the list.");
    throw e;
  }
}

export async function revokeOutsideAccount(db: Db, id: string, actorId: string) {
  const [entry] = await db.select().from(outsideAccounts).where(eq(outsideAccounts.id, id));
  if (!entry) throw notFound("Not on the list");
  if (entry.revokedAt) throw conflict("Already removed");
  await db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    await tx
      .update(outsideAccounts)
      .set({ revokedAt: new Date(), revokedById: actorId })
      .where(eq(outsideAccounts.id, id));
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "outside_account.revoked",
      entityType: "outside_account",
      entityId: id,
      detail: entry.email,
    });
  });
  return { revoked: entry.email };
}
