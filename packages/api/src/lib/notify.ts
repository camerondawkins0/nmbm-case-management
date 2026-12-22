import type { Db } from "@nmbm/db";
import { sql } from "drizzle-orm";
import type { NotificationKind, Permission } from "@nmbm/shared";
import { holdsAnySql } from "../plugins/authorize.js";

type Recipients = { userIds: string[] } | { holding: Permission[] };

// Tells people something happened, inside the app. Called by the service
// that did the thing, beside its audit line and in the same transaction
// where there is one.
//
// Whoever holds the permission is told, whether or not they can see the
// client: sight is decided each time the list is read
// (modules/notifications), because it changes and this row doesn't.
// Never the person who did it, and never a deactivated account.
export async function notify(
  db: Db,
  event: {
    kind: NotificationKind;
    entityId: string;
    participantId?: string | null;
    actorId: string | null;
    to: Recipients;
  },
) {
  if ("userIds" in event.to && event.to.userIds.length === 0) return;
  const who =
    "userIds" in event.to
      ? sql`u.id in (${sql.join(event.to.userIds.map((id) => sql`${id}::uuid`), sql`, `)})`
      : holdsAnySql(sql`u.id`, event.to.holding);
  // The same thing again is one row, unread again, not a second line.
  await db.execute(sql`
    insert into notifications (user_id, kind, entity_id, participant_id, actor_id)
    select u.id, ${event.kind}, ${event.entityId}::uuid, ${event.participantId ?? null}::uuid, ${event.actorId}::uuid
    from users u
    where u.active and u.id is distinct from ${event.actorId}::uuid and ${who}
    on conflict (user_id, kind, entity_id) do update
      set created_at = now(), read_at = null, actor_id = excluded.actor_id, participant_id = excluded.participant_id
  `);
}

// A client put on somebody's caseload: at admission, readmission,
// reassignment, or as the secondary case manager.
export async function notifyAssigned(db: Db, participantId: string, workerIds: string[], actorId: string) {
  await notify(db, { kind: "client_assigned", entityId: participantId, participantId, actorId, to: { userIds: workerIds } });
}
