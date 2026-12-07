import type { Db } from "@nmbm/db";
import { carePlanGoals, carePlans, configListItems, episodes, users } from "@nmbm/db";
import { asc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { todayInOrg, type GoalClose, type GoalCreate, type GoalUpdate, type GoalVoid } from "@nmbm/shared";
import { conflict, notFound, unprocessable } from "../../plugins/errors.js";
import { writeAudit } from "../../plugins/audit.js";
import { changedAfterApproval } from "./service.js";

// Goals under a care plan. The plan's text is the overall picture of what
// the client needs; each goal is one thing being worked on, tagged with a
// category from Settings. Closed with an outcome, or voided when added by
// mistake; never deleted, because notes point at them.

export async function findGoal(db: Db, id: string) {
  const [row] = await db
    .select({ goal: carePlanGoals, participantId: carePlans.participantId })
    .from(carePlanGoals)
    .innerJoin(carePlans, eq(carePlans.id, carePlanGoals.carePlanId))
    .where(eq(carePlanGoals.id, id));
  if (!row) throw notFound("Goal not found");
  return row;
}

// Goals are worked on the client's current stay, on a plan that isn't with
// the Clinical Director. The same lock as the plan's own text: what the
// reviewer is reading doesn't change under them.
async function assertPlanTakesGoals(db: Db, carePlanId: string) {
  const [plan] = await db
    .select({ status: carePlans.status, episodeStatus: episodes.status })
    .from(carePlans)
    .innerJoin(episodes, eq(episodes.id, carePlans.episodeId))
    .where(eq(carePlans.id, carePlanId));
  if (!plan) throw notFound("Care plan not found");
  if (plan.episodeStatus !== "open") throw conflict("This care plan is from a stay that has ended. Goals go on the current stay's plan.");
  if (plan.status === "pending_review") {
    throw conflict("The plan is with the Clinical Director for review. Its goals can't be changed until they respond.");
  }
  if (plan.status === "closed") throw conflict("This care plan is closed");
}

// A category from the goal categories list, and not retired, unless the goal
// already has it: retiring a category leaves it on the goals that use it.
async function assertCategory(db: Db, categoryId: string | null | undefined, current?: string | null) {
  if (!categoryId) return null;
  const [row] = await db
    .select({ listKey: configListItems.listKey, retiredAt: configListItems.retiredAt })
    .from(configListItems)
    .where(eq(configListItems.id, categoryId));
  if (!row || row.listKey !== "care_plan_goal_categories") throw unprocessable("Choose one of the goal categories");
  if (row.retiredAt && categoryId !== current) throw unprocessable("That category has been retired. Choose another.");
  return categoryId;
}

export async function addGoal(db: Db, carePlanId: string, input: GoalCreate, actorId: string) {
  await assertPlanTakesGoals(db, carePlanId);
  const categoryId = await assertCategory(db, input.categoryId);
  const [row] = await db
    .insert(carePlanGoals)
    .values({
      carePlanId,
      categoryId,
      title: input.title,
      detail: input.detail || null,
      targetDate: input.targetDate ?? null,
      createdById: actorId,
    })
    .returning();
  await writeAudit(db, { actorUserId: actorId, action: "care_plan_goal.added", entityType: "care_plan_goal", entityId: row.id });
  await changedAfterApproval(db, carePlanId, actorId, "a goal added");
  return row;
}

async function loadWritable(db: Db, id: string) {
  const { goal } = await findGoal(db, id);
  if (goal.voidedAt) throw conflict("This goal was voided");
  await assertPlanTakesGoals(db, goal.carePlanId);
  return goal;
}

export async function updateGoal(db: Db, id: string, input: GoalUpdate, actorId: string) {
  const goal = await loadWritable(db, id);
  if (goal.closedOn) throw conflict("This goal is closed. Reopen it to change it.");
  const categoryId = input.categoryId === undefined ? undefined : await assertCategory(db, input.categoryId, goal.categoryId);
  // Only what actually differs counts as a change: a save that changes
  // nothing writes nothing, and doesn't cost the plan its approval.
  const changes = {
    ...(input.title !== undefined && input.title !== goal.title ? { title: input.title } : {}),
    ...(input.detail !== undefined && (input.detail || null) !== goal.detail ? { detail: input.detail || null } : {}),
    ...(categoryId !== undefined && categoryId !== goal.categoryId ? { categoryId } : {}),
    ...(input.targetDate !== undefined && input.targetDate !== goal.targetDate ? { targetDate: input.targetDate } : {}),
  };
  if (Object.keys(changes).length === 0) return goal;
  const [row] = await db
    .update(carePlanGoals)
    .set({ ...changes, updatedAt: new Date() })
    .where(eq(carePlanGoals.id, id))
    .returning();
  // Which fields, never their values: a goal is about a person.
  await writeAudit(db, {
    actorUserId: actorId,
    action: "care_plan_goal.updated",
    entityType: "care_plan_goal",
    entityId: id,
    detail: Object.keys(changes).join(", "),
  });
  await changedAfterApproval(db, goal.carePlanId, actorId, "a goal changed");
  return row;
}

export async function closeGoal(db: Db, id: string, input: GoalClose, actorId: string) {
  const goal = await loadWritable(db, id);
  if (goal.closedOn) throw conflict("This goal is already closed");
  const [row] = await db
    .update(carePlanGoals)
    .set({ outcome: input.outcome, closedOn: todayInOrg(), closedById: actorId, closingNote: input.note || null, updatedAt: new Date() })
    .where(eq(carePlanGoals.id, id))
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "care_plan_goal.closed",
    entityType: "care_plan_goal",
    entityId: id,
    detail: input.outcome,
  });
  return row;
}

// Closed too soon, or the wrong outcome: back to open, and the trail keeps
// what it was closed as.
export async function reopenGoal(db: Db, id: string, actorId: string) {
  const goal = await loadWritable(db, id);
  if (!goal.closedOn) throw conflict("This goal is open");
  const [row] = await db
    .update(carePlanGoals)
    .set({ outcome: null, closedOn: null, closedById: null, closingNote: null, updatedAt: new Date() })
    .where(eq(carePlanGoals.id, id))
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "care_plan_goal.reopened",
    entityType: "care_plan_goal",
    entityId: id,
    detail: `was ${goal.outcome}, closed ${goal.closedOn}`,
  });
  return row;
}

export async function voidGoal(db: Db, id: string, input: GoalVoid, actorId: string) {
  const goal = await loadWritable(db, id);
  const [row] = await db
    .update(carePlanGoals)
    .set({ voidedAt: new Date(), voidedById: actorId, voidReason: input.reason, updatedAt: new Date() })
    .where(eq(carePlanGoals.id, id))
    .returning();
  await writeAudit(db, {
    actorUserId: actorId,
    action: "care_plan_goal.voided",
    entityType: "care_plan_goal",
    entityId: id,
    detail: input.reason,
  });
  await changedAfterApproval(db, goal.carePlanId, actorId, "a goal voided");
  return row;
}

const closer = alias(users, "closer");
const voider = alias(users, "voider");

// A plan's goals, oldest first, voided ones included (marked) so nothing
// silently disappears from the record. How many notes name each goal, and
// the latest one's date, are counted here rather than stored.
export async function listForPlan(db: Db, carePlanId: string) {
  return db
    .select({
      id: carePlanGoals.id,
      carePlanId: carePlanGoals.carePlanId,
      title: carePlanGoals.title,
      detail: carePlanGoals.detail,
      categoryId: carePlanGoals.categoryId,
      categoryName: configListItems.label,
      categoryRetired: sql<boolean>`${configListItems.retiredAt} is not null`,
      targetDate: carePlanGoals.targetDate,
      outcome: carePlanGoals.outcome,
      closedOn: carePlanGoals.closedOn,
      closedByName: closer.displayName,
      closingNote: carePlanGoals.closingNote,
      voidedAt: carePlanGoals.voidedAt,
      voidedByName: voider.displayName,
      voidReason: carePlanGoals.voidReason,
      createdAt: carePlanGoals.createdAt,
      createdByName: users.displayName,
      // Spelled out: inside a subquery Drizzle writes columns without their
      // table, and a bare "id" there would be the note's own.
      noteCount: sql<number>`(select count(*)::int from "notes" n where n.goal_id = "care_plan_goals"."id")`,
      lastNoteDate: sql<string | null>`(select max(n.service_date)::text from "notes" n where n.goal_id = "care_plan_goals"."id")`,
    })
    .from(carePlanGoals)
    .innerJoin(users, eq(users.id, carePlanGoals.createdById))
    .leftJoin(closer, eq(closer.id, carePlanGoals.closedById))
    .leftJoin(voider, eq(voider.id, carePlanGoals.voidedById))
    .leftJoin(configListItems, eq(configListItems.id, carePlanGoals.categoryId))
    .where(eq(carePlanGoals.carePlanId, carePlanId))
    .orderBy(asc(carePlanGoals.createdAt));
}

// A note can name a goal on its own stay's plan that's still being worked
// on. Revising a note may keep the goal it already names, even if that goal
// has since closed.
export async function assertNoteGoal(db: Db, goalId: string | null | undefined, episodeId: string, current?: string | null) {
  if (!goalId) return null;
  const [row] = await db
    .select({ episodeId: carePlans.episodeId, closedOn: carePlanGoals.closedOn, voidedAt: carePlanGoals.voidedAt })
    .from(carePlanGoals)
    .innerJoin(carePlans, eq(carePlans.id, carePlanGoals.carePlanId))
    .where(eq(carePlanGoals.id, goalId));
  // Another client's goal answers the same as one that doesn't exist.
  if (!row || row.episodeId !== episodeId) throw unprocessable("Choose one of this client's care plan goals");
  if (goalId === current) return goalId;
  if (row.voidedAt) throw unprocessable("That goal was voided. Choose another, or none.");
  if (row.closedOn) throw unprocessable("That goal is closed. Reopen it, or choose another.");
  return goalId;
}
