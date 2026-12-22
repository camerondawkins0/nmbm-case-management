import type { Db } from "@nmbm/db";
import { assignments, secondaryAssignments, episodes, users } from "@nmbm/db";
import { eq, and, isNull, isNotNull, gte, desc, sql, inArray } from "drizzle-orm";
import { hiddenDetailFields, type Permission, type RestrictedDetailField } from "@nmbm/shared";
import { conflict, notFound } from "../plugins/errors.js";
import { getPermissions, holdsAnySql } from "../plugins/authorize.js";
import { getSetting } from "./settings.js";

export type CallerScope = {
  id: string;
  // U5: "own assignments" for a front-line worker. Anyone without
  // participants.read.all only ever sees their own caseload, and that's
  // enforced in the query rather than in the UI.
  canReadAll: boolean;
  // R10: may find and open any closed record — intake, for readmission.
  // Implied by read.all. Grants nothing on active cases.
  canReadClosed: boolean;
  // The record's restricted details this person may not see (External
  // ID, prior authorization number): left out of whatever they're sent.
  hiddenDetails: RestrictedDetailField[];
  // Clinical staff (notes.clinical_staff): the only people who read,
  // fill in, send or void what's on a form marked clinical.
  clinical: boolean;
};

export async function resolveScope(db: Db, userId: string): Promise<CallerScope> {
  const permissions = await getPermissions(db, userId);
  const canReadAll = permissions.has("participants.read.all");
  return {
    id: userId,
    canReadAll,
    canReadClosed: canReadAll || permissions.has("participants.read.closed"),
    hiddenDetails: hiddenDetailFields(permissions),
    clinical: permissions.has("notes.clinical_staff"),
  };
}

// A secondary case manager works the case too, so it's on their caseload
// for seeing and writing alike: every check that reads the caseload
// (canSee, canWrite, the review queues, the dashboard) takes them in
// through here. The former-worker window below doesn't: that's the
// *last case manager's*, and a secondary isn't one.
export async function caseloadParticipantIds(db: Db, workerId: string): Promise<string[]> {
  const [primary, secondary] = await Promise.all([
    db
      .select({ participantId: assignments.participantId })
      .from(assignments)
      .where(and(eq(assignments.workerId, workerId), isNull(assignments.endedAt))),
    db
      .select({ participantId: secondaryAssignments.participantId })
      .from(secondaryAssignments)
      .where(and(eq(secondaryAssignments.workerId, workerId), isNull(secondaryAssignments.endedAt))),
  ]);
  return [...new Set([...primary, ...secondary].map((r) => r.participantId))];
}

// Everyone working a case today: the case manager and the secondary.
export async function workersOn(db: Db, participantId: string): Promise<string[]> {
  const [primary, secondary] = await Promise.all([
    db
      .select({ workerId: assignments.workerId })
      .from(assignments)
      .where(and(eq(assignments.participantId, participantId), isNull(assignments.endedAt))),
    db
      .select({ workerId: secondaryAssignments.workerId })
      .from(secondaryAssignments)
      .where(and(eq(secondaryAssignments.participantId, participantId), isNull(secondaryAssignments.endedAt))),
  ]);
  return [...primary, ...secondary].map((r) => r.workerId);
}

const hasOpenEpisode = (participantId: unknown) =>
  sql`exists (select 1 from ${episodes} e where e.participant_id = ${participantId} and e.status = 'open')`;

// R10, NMBM's answer: the worker "should still see them, especially if
// they are the last assigned case manager". So: only the *last*
// assignment counts — a worker who handed the case on months before it
// closed gets nothing — and only for the configured window after it
// ended. Read access only; a closed record takes no notes.
export async function formerCaseload(
  db: Db,
  workerId: string,
): Promise<{ participantId: string; accessUntil: Date }[]> {
  const days = await getSetting(db, "former_worker_access_days");
  if (days <= 0) return [];
  const cutoff = new Date(Date.now() - days * 86_400_000);

  const latest = db
    .selectDistinctOn([assignments.participantId], {
      participantId: assignments.participantId,
      workerId: assignments.workerId,
      endedAt: assignments.endedAt,
    })
    .from(assignments)
    .orderBy(assignments.participantId, desc(assignments.startedAt))
    .as("latest");

  const rows = await db
    .select({ participantId: latest.participantId, endedAt: latest.endedAt })
    .from(latest)
    .where(
      and(
        eq(latest.workerId, workerId),
        isNotNull(latest.endedAt),
        gte(latest.endedAt, cutoff),
        sql`not ${hasOpenEpisode(latest.participantId)}`,
      ),
    );

  return rows.map((r) => ({
    participantId: r.participantId,
    accessUntil: new Date(r.endedAt!.getTime() + days * 86_400_000),
  }));
}

async function isClosedRecord(db: Db, participantId: string) {
  // Closed means has had an episode and has none open — a record that
  // never had one isn't a former participant.
  const [row] = await db
    .select({
      any: sql<number>`count(*)::int`,
      open: sql<number>`count(*) filter (where ${episodes.status} = 'open')::int`,
    })
    .from(episodes)
    .where(eq(episodes.participantId, participantId));
  return (row?.any ?? 0) > 0 && (row?.open ?? 0) === 0;
}

// Guessing another worker's participant id must not be a way around
// caseload scoping, so every by-id read goes through this.
export async function canSeeParticipant(
  db: Db,
  caller: CallerScope,
  participantId: string,
): Promise<boolean> {
  if (caller.canReadAll) return true;
  if ((await caseloadParticipantIds(db, caller.id)).includes(participantId)) return true;
  if (caller.canReadClosed && (await isClosedRecord(db, participantId))) return true;
  return (await formerCaseload(db, caller.id)).some((f) => f.participantId === participantId);
}

// Writing needs more than reading. The former worker's window (R10)
// and intake's sight of closed records are for looking — "read access
// only" — so a consent, referral, document, form, care plan or detail
// change goes only onto a record that's on the caller's caseload now,
// or to somebody who can see every record. Readmission and follow-up
// calls are the two writes made on closed records, and they say so
// where they check.
export async function canWriteParticipant(db: Db, caller: CallerScope, participantId: string): Promise<boolean> {
  if (caller.canReadAll) return true;
  return (await caseloadParticipantIds(db, caller.id)).includes(participantId);
}

// For lists that span many records — review queues, the follow-up
// queue — the ids the caller may see, or "all". The same three rules as
// canSeeParticipant, computed once rather than per row.
export async function visibleParticipantIds(db: Db, caller: CallerScope): Promise<Set<string> | "all"> {
  if (caller.canReadAll) return "all";
  const ids = new Set(await caseloadParticipantIds(db, caller.id));
  for (const f of await formerCaseload(db, caller.id)) ids.add(f.participantId);
  if (caller.canReadClosed) {
    const closed = await db
      .selectDistinct({ id: episodes.participantId })
      .from(episodes)
      .where(sql`not ${hasOpenEpisode(episodes.participantId)}`);
    for (const c of closed) ids.add(c.id);
  }
  return ids;
}

export function keepVisible<T extends { participantId: string }>(rows: T[], visible: Set<string> | "all") {
  return visible === "all" ? rows : rows.filter((r) => visible.has(r.participantId));
}

// Who a case can be handed to: somebody who documents contacts and can
// see the client once it's theirs. Anyone else — the system
// administrator, QA, billing — would hold a case nobody works, with its
// no-contact ladder and care plan clocks running on nobody's screen.
// By permission, so a role NMBM add for case work qualifies the moment
// it can do both.
// An extra counts here as it does everywhere (plugins/authorize.ts).
function holdsAny(codes: Permission[]) {
  return holdsAnySql(sql`"users"."id"`, codes);
}

export async function listCaseloadWorkers(db: Db, onlyId?: string) {
  return db
    .select({ id: users.id, displayName: users.displayName, email: users.email })
    .from(users)
    .where(
      and(
        eq(users.active, true),
        holdsAny(["notes.write"]),
        holdsAny(["participants.read.own", "participants.read.all"]),
        onlyId ? eq(users.id, onlyId) : undefined,
      ),
    )
    .orderBy(users.displayName);
}

// Checked wherever a case is given to somebody: admission, readmission,
// reassignment, and a secondary case manager. The picker only offers these people, but the picker
// isn't the control.
export async function assertCaseloadWorker(db: Db, workerId: string) {
  const [worker] = await db.select().from(users).where(eq(users.id, workerId));
  if (!worker) throw notFound("Assigned worker not found");
  if (!worker.active) throw conflict("That worker's account is deactivated");
  const [ok] = await listCaseloadWorkers(db, workerId);
  if (!ok) {
    throw conflict(
      `${worker.displayName} can't take a caseload: their roles and extra permissions don't let them both write notes and see clients.`,
    );
  }
  return worker;
}
