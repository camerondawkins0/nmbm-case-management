import type { Db } from "@nmbm/db";
import { carePlans, participants, episodes, users } from "@nmbm/db";
import { eq, and, inArray, desc, sql } from "drizzle-orm";
import type { CarePlanCreate, CarePlanStatus } from "@nmbm/shared";
import { addDays, CARE_PLAN_REVIEW_INTERVAL_DAYS, todayInOrg } from "@nmbm/shared";

// Counted from the Long Beach day the plan was approved; the UTC day was
// the next one for anything approved after 4pm.
export function nextReviewDate(from = new Date()): string {
  return addDays(todayInOrg(from), CARE_PLAN_REVIEW_INTERVAL_DAYS);
}

export async function insert(db: Db, input: CarePlanCreate) {
  const [row] = await db
    .insert(carePlans)
    .values({
      participantId: input.participantId,
      episodeId: input.episodeId,
      goals: input.goals,
      status: "draft",
      nextReviewDue: nextReviewDate(),
    })
    .returning();
  return row;
}

export async function openEpisodeFor(db: Db, participantId: string) {
  const [row] = await db
    .select({ id: episodes.id })
    .from(episodes)
    .where(and(eq(episodes.participantId, participantId), eq(episodes.status, "open")));
  return row;
}

export async function findById(db: Db, id: string) {
  const [row] = await db.select().from(carePlans).where(eq(carePlans.id, id));
  return row;
}

// Written whenever an approval is about to be replaced or taken off, too: a
// plan approved by the release before 0054 holds only the current one.
export const keepFirstApproval = {
  firstApprovedAt: sql<Date>`coalesce("care_plans"."first_approved_at", "care_plans"."approved_at")`,
  firstApprovedById: sql<string>`coalesce("care_plans"."first_approved_by_id", "care_plans"."approved_by_id")`,
};

export async function setStatus(
  db: Db,
  id: string,
  status: CarePlanStatus,
  fields: { reviewNote?: string | null; approvedById?: string | null; resetReviewClock?: boolean },
) {
  const [row] = await db
    .update(carePlans)
    .set({
      status,
      reviewNote: fields.reviewNote ?? null,
      ...(fields.approvedById
        ? {
            firstApprovedAt: sql`coalesce("care_plans"."first_approved_at", "care_plans"."approved_at", now())`,
            firstApprovedById: sql`coalesce("care_plans"."first_approved_by_id", "care_plans"."approved_by_id", ${fields.approvedById}::uuid)`,
          }
        : keepFirstApproval),
      approvedById: fields.approvedById ?? null,
      approvedAt: fields.approvedById ? new Date() : null,
      // M9: approving is what restarts the two-week review clock.
      ...(fields.resetReviewClock ? { nextReviewDue: nextReviewDate() } : {}),
      updatedAt: new Date(),
    })
    .where(eq(carePlans.id, id))
    .returning();
  return row;
}

export async function updateGoals(db: Db, id: string, goals: string) {
  const [row] = await db
    .update(carePlans)
    .set({ goals, updatedAt: new Date() })
    .where(eq(carePlans.id, id))
    .returning();
  return row;
}

// U6: the Clinical Director's queue — plans submitted and waiting.
export async function listAwaitingReview(db: Db) {
  return db
    .select({
      id: carePlans.id,
      goals: carePlans.goals,
      status: carePlans.status,
      updatedAt: carePlans.updatedAt,
      participantId: participants.id,
      firstName: participants.firstName,
      lastName: participants.lastName,
    })
    .from(carePlans)
    .innerJoin(participants, eq(participants.id, carePlans.participantId))
    .where(eq(carePlans.status, "pending_review"))
    .orderBy(desc(carePlans.updatedAt));
}
