import type { Db } from "@nmbm/db";
import { consents, participants, supportPeople, users } from "@nmbm/db";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { SupportPeople, SupportPerson, SupportPersonInput } from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { isUsable } from "../consents/service.js";

// The people a client wants involved in their care, each with the release
// that lets NMBM talk to them (migration 0054). An emergency contact isn't
// one: that's who to call, not who may be told.

export async function listFor(db: Db, participantIds: string[]): Promise<Map<string, SupportPeople>> {
  const out = new Map<string, SupportPeople>();
  if (participantIds.length === 0) return out;
  const [clients, rows] = await Promise.all([
    db
      .select({ id: participants.id, noneRecordedAt: participants.noSupportPeopleAt })
      .from(participants)
      .where(inArray(participants.id, participantIds)),
    db
      .select({
        participantId: supportPeople.participantId,
        id: supportPeople.id,
        name: supportPeople.name,
        relationship: supportPeople.relationship,
        phone: supportPeople.phone,
        consentId: supportPeople.consentId,
        consentName: consents.formName,
        expiresDate: consents.expiresDate,
        revokedAt: consents.revokedAt,
        recordedByName: users.displayName,
      })
      .from(supportPeople)
      .innerJoin(users, eq(users.id, supportPeople.recordedById))
      .leftJoin(consents, eq(consents.id, supportPeople.consentId))
      .where(and(inArray(supportPeople.participantId, participantIds), isNull(supportPeople.removedAt)))
      .orderBy(asc(supportPeople.createdAt)),
  ]);
  for (const c of clients) out.set(c.id, { people: [], noneRecordedAt: c.noneRecordedAt });
  for (const { participantId, expiresDate, revokedAt, ...p } of rows) {
    out.get(participantId)?.people.push({
      ...p,
      releaseCurrent: p.consentId && expiresDate ? isUsable({ expiresDate, revokedAt }) : null,
    } satisfies SupportPerson);
  }
  return out;
}

// A release of information, on this client's own record, still standing.
async function assertRelease(db: Db, participantId: string, consentId: string | null | undefined) {
  if (!consentId) return null;
  const [row] = await db.select().from(consents).where(eq(consents.id, consentId));
  if (!row || row.participantId !== participantId || row.type !== "release_of_information") {
    throw unprocessable("Choose one of this client's releases of information");
  }
  if (!isUsable(row)) throw unprocessable("That release has run out or was revoked. Record a new one first.");
  return row.id;
}

export async function add(db: Db, participantId: string, input: SupportPersonInput, actorId: string) {
  const consentId = await assertRelease(db, participantId, input.consentId);
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const [row] = await tx
      .insert(supportPeople)
      .values({
        participantId,
        name: input.name,
        relationship: input.relationship ?? null,
        phone: input.phone ?? null,
        consentId,
        recordedById: actorId,
      })
      .returning();
    // Somebody is, so "none" is no longer true.
    await tx.update(participants).set({ noSupportPeopleAt: null, noSupportPeopleById: null }).where(eq(participants.id, participantId));
    await audit(tx, participantId, "added", actorId);
    return row!;
  });
}

export async function find(db: Db, id: string) {
  const [row] = await db.select().from(supportPeople).where(eq(supportPeople.id, id));
  if (!row) throw notFound("Support person not found");
  return row;
}

export async function change(db: Db, id: string, input: SupportPersonInput, actorId: string) {
  const person = await find(db, id);
  if (person.removedAt) throw conflict("They've been taken off this record");
  // The release already named can stay once it has run out, so their phone
  // number can be put right without a new one.
  const consentId = input.consentId === person.consentId ? person.consentId : await assertRelease(db, person.participantId, input.consentId);
  const [row] = await db
    .update(supportPeople)
    .set({ name: input.name, relationship: input.relationship ?? null, phone: input.phone ?? null, consentId })
    .where(eq(supportPeople.id, id))
    .returning();
  await audit(db, person.participantId, "changed", actorId);
  return row!;
}

export async function remove(db: Db, id: string, actorId: string) {
  const [row] = await db
    .update(supportPeople)
    .set({ removedAt: new Date(), removedById: actorId })
    .where(and(eq(supportPeople.id, id), isNull(supportPeople.removedAt)))
    .returning();
  if (!row) throw conflict("They've already been taken off this record");
  await audit(db, row.participantId, "removed", actorId);
  return row;
}

/** Records that the client has nobody they want involved, or takes that back. */
export async function markNone(db: Db, participantId: string, none: boolean, actorId: string) {
  if (none && ((await listFor(db, [participantId])).get(participantId)?.people.length ?? 0) > 0) {
    throw conflict("Somebody is listed. Remove them first.");
  }
  await db
    .update(participants)
    .set(none ? { noSupportPeopleAt: new Date(), noSupportPeopleById: actorId } : { noSupportPeopleAt: null, noSupportPeopleById: null })
    .where(eq(participants.id, participantId));
  await audit(db, participantId, none ? "none recorded" : "none taken back", actorId);
}

// That it happened, never who they are: a name is PHI.
const audit = (db: Db, participantId: string, what: string, actorId: string) =>
  writeAudit(db, {
    actorUserId: actorId,
    action: "participant.support_people_changed",
    entityType: "participant",
    entityId: participantId,
    detail: `Support people: ${what}`,
  });
