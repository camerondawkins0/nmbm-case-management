import type { Db } from "@nmbm/db";
import { configListItems, participants, participantTags, users } from "@nmbm/db";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { clientTagState, todayInOrg, type ClientTagAdd, type ClientTagUpdate } from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";

// Tags on a client: the contract or funded program they're served under.
// The tags are the client_tags Settings list; a row here puts one on one
// client, for the days it applies when the contract has a term. Removed,
// never deleted. Whether a tag is current comes from its days and today
// (clientTagState), so nothing has to run for a contract to end on time.

export async function findTag(db: Db, id: string) {
  const [row] = await db.select().from(participantTags).where(eq(participantTags.id, id));
  if (!row) throw notFound("Tag not found");
  return row;
}

// Every tag on the record that hasn't been removed, ended ones too: the
// record is where somebody looks to see what a client was under, and when.
export async function listForParticipant(db: Db, participantId: string, today = todayInOrg()) {
  const rows = await db
    .select({
      id: participantTags.id,
      tagId: participantTags.tagId,
      label: configListItems.label,
      description: configListItems.description,
      tagRetired: sql<boolean>`${configListItems.retiredAt} is not null`,
      startsOn: participantTags.startsOn,
      endsOn: participantTags.endsOn,
      addedAt: participantTags.addedAt,
      addedByName: users.displayName,
    })
    .from(participantTags)
    .innerJoin(configListItems, eq(configListItems.id, participantTags.tagId))
    .leftJoin(users, eq(users.id, participantTags.addedById))
    .where(and(eq(participantTags.participantId, participantId), isNull(participantTags.removedAt)))
    .orderBy(asc(configListItems.sortOrder), asc(configListItems.label), asc(participantTags.startsOn));
  return rows.map((r) => ({ ...r, state: clientTagState(r, today) }));
}

export type TagChip = { id: string; label: string };

// The tags current today on each of these clients, for the lists. In the
// administrator's order, so every list reads the same way.
export async function currentFor(db: Db, participantIds: string[], today = todayInOrg()) {
  const byClient = new Map<string, TagChip[]>();
  if (participantIds.length === 0) return byClient;
  const rows = await db
    .select({ participantId: participantTags.participantId, id: participantTags.tagId, label: configListItems.label })
    .from(participantTags)
    .innerJoin(configListItems, eq(configListItems.id, participantTags.tagId))
    .where(
      and(
        inArray(participantTags.participantId, participantIds),
        isNull(participantTags.removedAt),
        sql`(${participantTags.startsOn} is null or ${participantTags.startsOn} <= ${today}::date)`,
        sql`(${participantTags.endsOn} is null or ${participantTags.endsOn} >= ${today}::date)`,
      ),
    )
    .orderBy(asc(configListItems.sortOrder), asc(configListItems.label));
  for (const { participantId, id, label } of rows) {
    const chips = byClient.get(participantId) ?? [];
    // Two periods of one tag can't both be current (they'd overlap), but
    // a chip is about the tag, so it's listed once whatever happens.
    if (!chips.some((c) => c.id === id)) chips.push({ id, label });
    byClient.set(participantId, chips);
  }
  return byClient;
}

// A tag from the client tags list that is still offered.
async function assertTag(db: Db, tagId: string) {
  const [row] = await db
    .select({ listKey: configListItems.listKey, label: configListItems.label, retiredAt: configListItems.retiredAt })
    .from(configListItems)
    .where(eq(configListItems.id, tagId));
  if (!row || row.listKey !== "client_tags") throw unprocessable("Choose one of the client tags");
  if (row.retiredAt) throw unprocessable("That tag has been retired. Choose another.");
  return row.label;
}

async function tagLabel(db: Db, tagId: string) {
  const [row] = await db.select({ label: configListItems.label }).from(configListItems).where(eq(configListItems.id, tagId));
  return row?.label ?? "a tag";
}

// Two periods of the same tag on one client can't overlap: "under the
// contract from March" twice over would count them twice in a report. A
// missing day is open-ended, so it overlaps everything on that side.
// Run under the lock on the client, so two people adding at once can't
// both pass.
async function assertNoOverlap(
  tx: Db,
  participantId: string,
  tagId: string,
  period: { startsOn: string | null; endsOn: string | null },
  label: string,
  except?: string,
) {
  const [clash] = await tx
    .select({ id: participantTags.id })
    .from(participantTags)
    .where(
      and(
        eq(participantTags.participantId, participantId),
        eq(participantTags.tagId, tagId),
        isNull(participantTags.removedAt),
        except ? ne(participantTags.id, except) : undefined,
        sql`(${period.startsOn}::date is null or ${participantTags.endsOn} is null or ${participantTags.endsOn} >= ${period.startsOn}::date)`,
        sql`(${period.endsOn}::date is null or ${participantTags.startsOn} is null or ${participantTags.startsOn} <= ${period.endsOn}::date)`,
      ),
    )
    .limit(1);
  if (clash) {
    throw conflict(`This client already has "${label}" for some of those dates. Change the dates on that one instead.`);
  }
}

async function lockClient(tx: Db, participantId: string) {
  await tx.select({ id: participants.id }).from(participants).where(eq(participants.id, participantId)).for("update");
}

// Read again under the lock, so a change made while waiting for it is seen.
async function lockedTag(tx: Db, id: string) {
  await lockClient(tx, (await findTag(tx, id)).participantId);
  return findTag(tx, id);
}

const periodWords = (p: { startsOn: string | null; endsOn: string | null }) =>
  [p.startsOn && `from ${p.startsOn}`, p.endsOn && `to ${p.endsOn}`].filter(Boolean).join(" ") || "no dates";

export async function addTag(db: Db, participantId: string, input: ClientTagAdd, actorId: string) {
  const label = await assertTag(db, input.tagId);
  const period = { startsOn: input.startsOn ?? null, endsOn: input.endsOn ?? null };
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    await lockClient(tx, participantId);
    await assertNoOverlap(tx, participantId, input.tagId, period, label);
    const [row] = await tx
      .insert(participantTags)
      .values({ participantId, tagId: input.tagId, ...period, addedById: actorId })
      .returning();
    // The tag's name is the administrator's wording, not something typed
    // about the client, and the trail is useless without it.
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "participant_tag.added",
      entityType: "participant",
      entityId: participantId,
      detail: `${label}, ${periodWords(period)}`,
    });
    return row!;
  });
}

export async function updateTag(db: Db, id: string, input: ClientTagUpdate, actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const current = await lockedTag(tx, id);
    if (current.removedAt) throw conflict("This tag was removed");
    const period = {
      startsOn: input.startsOn === undefined ? current.startsOn : input.startsOn,
      endsOn: input.endsOn === undefined ? current.endsOn : input.endsOn,
    };
    // One day sent alone can cross the other, which stays as it was.
    if (period.startsOn && period.endsOn && period.endsOn < period.startsOn) {
      throw unprocessable("The end date can't be before the start date");
    }
    if (period.startsOn === current.startsOn && period.endsOn === current.endsOn) return current;
    const label = await tagLabel(tx, current.tagId);
    await assertNoOverlap(tx, current.participantId, current.tagId, period, label, id);
    const [row] = await tx
      .update(participantTags)
      .set({ ...period, updatedById: actorId, updatedAt: new Date() })
      .where(eq(participantTags.id, id))
      .returning();
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "participant_tag.dates_changed",
      entityType: "participant",
      entityId: current.participantId,
      detail: `${label}: ${periodWords(current)} → ${periodWords(period)}`,
    });
    return row!;
  });
}

// For a tag put on by mistake, or one that no longer applies and has no
// end date worth keeping. A contract that ended is better given its end
// date: then the record and reports still say the client was under it.
export async function removeTag(db: Db, id: string, actorId: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const current = await lockedTag(tx, id);
    if (current.removedAt) throw conflict("This tag was already removed");
    const [row] = await tx
      .update(participantTags)
      .set({ removedAt: new Date(), removedById: actorId })
      .where(and(eq(participantTags.id, id), isNull(participantTags.removedAt)))
      .returning();
    await writeAudit(tx, {
      actorUserId: actorId,
      action: "participant_tag.removed",
      entityType: "participant",
      entityId: current.participantId,
      detail: `${await tagLabel(tx, current.tagId)}, ${periodWords(current)}`,
    });
    return row!;
  });
}
