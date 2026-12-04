import type { Db } from "@nmbm/db";
import { auditLog, users } from "@nmbm/db";
import { eq, desc } from "drizzle-orm";

// Entries about the system and the people who run it, not about clients.
// Their details are staff addresses, role and form names, settings — fine
// for anyone who may read the trail. Everything else (a participant, an
// episode, a note, a consent, a referral, a placement, a cohort roster…)
// may name a client in its detail, so it's shown without one to a reader
// who can't see every client: an outside maintainer, or a role NMBM make
// to read the log and nothing more. An allowlist, so an entity type added
// later is hidden until somebody decides it's safe.
const SYSTEM_ENTITY_TYPES = new Set([
  "user",
  "role",
  "staff_invite",
  "outside_account",
  "setting",
  "config_list",
  "config_list_item",
  "note_template",
  "assessment_form",
  "program",
  "partner_link",
  "session",
]);

// Read side of the append-only log. There is deliberately no write
// endpoint: entries come from the services that perform the action, so
// the trail can't be edited to disagree with what happened.
export async function listRecent(db: Db, limit: number, opts: { clientDetail: boolean }) {
  const rows = await db
    .select({
      id: auditLog.id,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      detail: auditLog.detail,
      createdAt: auditLog.createdAt,
      actorName: users.displayName,
      actorEmail: users.email,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorUserId))
    .orderBy(desc(auditLog.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500));
  if (opts.clientDetail) return rows.map((row) => ({ ...row, redacted: false }));
  return rows.map((row) =>
    SYSTEM_ENTITY_TYPES.has(row.entityType)
      ? { ...row, redacted: false }
      : // The id too: with it, anyone who can later see the record could
        // join it back to whoever was looked at, and when.
        { ...row, entityId: null, detail: null, redacted: true },
  );
}
