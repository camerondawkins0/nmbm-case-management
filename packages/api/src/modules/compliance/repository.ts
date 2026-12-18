import type { Db } from "@nmbm/db";
import { consents, notes } from "@nmbm/db";
import { and, eq, inArray, isNull } from "drizzle-orm";

// General services consents not revoked, for the clients given. Whether
// each one is still in date is worked out by the caller from the day,
// the same way the record does it (consents/service.ts effectiveStatus).
export async function generalConsents(db: Db, participantIds: string[]) {
  if (participantIds.length === 0) return [];
  return db
    .select({ participantId: consents.participantId, expiresDate: consents.expiresDate, revokedAt: consents.revokedAt })
    .from(consents)
    .where(
      and(
        inArray(consents.participantId, participantIds),
        eq(consents.type, "general_services"),
        isNull(consents.revokedAt),
      ),
    );
}

// Notes nobody has signed off yet, for the clients given. Every review
// queue counts here, whoever is looking: QA wants to know the CHW
// supervisor's queue is behind even if they can't sign those notes.
export async function notesAwaitingReview(db: Db, participantIds: string[]) {
  if (participantIds.length === 0) return [];
  return db
    .select({ participantId: notes.participantId, createdAt: notes.createdAt })
    .from(notes)
    .where(and(inArray(notes.participantId, participantIds), eq(notes.status, "pending_review")));
}
