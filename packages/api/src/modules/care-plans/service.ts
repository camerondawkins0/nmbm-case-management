import type { Db } from "@nmbm/db";
import type { CarePlanCreate, CarePlanReview } from "@nmbm/shared";
import { notFound, conflict, badRequest } from "../../plugins/errors.js";
import * as repository from "./repository.js";
import { writeAudit } from "../../plugins/audit.js";
import { notify } from "../../lib/notify.js";
import { workersOn } from "../../lib/caseload.js";
import { carePlans } from "@nmbm/db";
import { and, eq } from "drizzle-orm";

// One plan per stay, on the client's open stay. The record and the M9
// clocks read the episode's plan; a second one was saved and never
// shown, and a plan filed against somebody else's episode would sit on
// the wrong person's record. The unique index on the episode is what
// refuses a second plan, including two arriving at once.
export async function createCarePlan(db: Db, input: CarePlanCreate) {
  const episode = await repository.openEpisodeFor(db, input.participantId);
  if (!episode) throw conflict("This participant has no open episode — readmit them first");
  if (episode.id !== input.episodeId) throw conflict("Care plans can only be added to the open episode");
  try {
    return await repository.insert(db, input);
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw conflict(ONE_PLAN);
    throw e;
  }
}

const ONE_PLAN = "This stay already has a care plan. Edit that one instead.";

async function load(db: Db, id: string) {
  const plan = await repository.findById(db, id);
  if (!plan) throw notFound("Care plan not found");
  return plan;
}

export async function updateGoals(db: Db, id: string, goals: string, actorId: string) {
  const plan = await load(db, id);
  if (plan.status === "pending_review") {
    throw conflict("Plan is with the Clinical Director for review — it can't be edited now");
  }
  // Saving the same words isn't a change, and shouldn't cost an approval.
  if (goals === plan.goals) return plan;
  const row = await repository.updateGoals(db, id, goals);
  return (await changedAfterApproval(db, id, actorId, "the overall plan")) ?? row;
}

// Cameron (2026-12-07): what the Clinical Director approved is the plan
// and its goals, so changing either afterwards takes the approval off.
// The plan goes back to draft rather than straight into the queue, so the
// worker can make all their changes and then submit once; a plan locked
// after the first of several goals would be no use. Closing or reopening a
// goal is progress on the plan, not a change to it, and leaves it approved.
export async function changedAfterApproval(db: Db, planId: string, actorId: string, what: string) {
  const [row] = await db
    .update(carePlans)
    // The plan was still first approved when it was (repository.setStatus),
    // which is what a health plan's audit asks.
    .set({
      status: "draft",
      ...repository.keepFirstApproval,
      approvedById: null,
      approvedAt: null,
      reviewNote: null,
      updatedAt: new Date(),
    })
    .where(and(eq(carePlans.id, planId), eq(carePlans.status, "approved")))
    .returning();
  if (!row) return null;
  await writeAudit(db, {
    actorUserId: actorId,
    action: "care_plan.changed_after_approval",
    entityType: "care_plan",
    entityId: planId,
    detail: what,
  });
  return row;
}

// U6: a CHW submits, they don't self-approve. Sending it back to the
// author is a state change, not a delete-and-redo, so the review note
// survives for them to read.
export async function submitForReview(db: Db, id: string, actorId: string) {
  const plan = await load(db, id);
  if (plan.status === "pending_review") throw conflict("Already submitted");
  if (plan.status === "approved") throw conflict("Already approved");
  const row = await repository.setStatus(db, id, "pending_review", {});
  await notify(db, {
    kind: "care_plan_submitted",
    entityId: id,
    participantId: plan.participantId,
    actorId,
    to: { holding: ["care_plans.approve"] },
  });
  return row;
}

// A plan doesn't record who wrote it, and it belongs to the case: what
// was decided goes to whoever is working it now.
async function notifyWorkers(
  db: Db,
  kind: "care_plan_approved" | "care_plan_returned",
  plan: { id: string; participantId: string },
  actorId: string,
) {
  await notify(db, {
    kind,
    entityId: plan.id,
    participantId: plan.participantId,
    actorId,
    to: { userIds: await workersOn(db, plan.participantId) },
  });
}

export async function approve(db: Db, id: string, approverId: string) {
  const plan = await load(db, id);
  if (plan.status !== "pending_review") {
    throw conflict("Only a plan submitted for review can be approved");
  }
  const row = await repository.setStatus(db, id, "approved", {
    approvedById: approverId,
    resetReviewClock: true,
  });
  await writeAudit(db, {
    actorUserId: approverId,
    action: "care_plan.approved",
    entityType: "care_plan",
    entityId: id,
  });
  await notifyWorkers(db, "care_plan_approved", plan, approverId);
  return row;
}

export async function returnForRevision(
  db: Db,
  id: string,
  input: CarePlanReview,
  reviewerId: string,
) {
  const plan = await load(db, id);
  if (plan.status !== "pending_review") {
    throw conflict("Only a plan submitted for review can be returned");
  }
  if (!input.reviewNote) {
    // Returning without saying why just costs the author a round trip.
    throw badRequest("Say why the plan is being returned");
  }
  const row = await repository.setStatus(db, id, "needs_revision", {
    reviewNote: input.reviewNote,
  });
  await writeAudit(db, {
    actorUserId: reviewerId,
    action: "care_plan.returned",
    entityType: "care_plan",
    entityId: id,
    detail: input.reviewNote,
  });
  await notifyWorkers(db, "care_plan_returned", plan, reviewerId);
  return row;
}

export async function listAwaitingReview(db: Db) {
  return repository.listAwaitingReview(db);
}
