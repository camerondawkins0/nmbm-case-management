import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { z } from "zod";
import { carePlanCoverageSchema, carePlanCreateSchema, carePlanReviewSchema, carePlanShareSchema, carePlanShareVoidSchema, goalCloseSchema, goalCreateSchema, goalUpdateSchema, goalVoidSchema } from "@nmbm/shared";
import { authorize } from "../../plugins/authorize.js";
import { resolveScope, keepVisible, visibleParticipantIds } from "../../lib/caseload.js";
import { assertCanSee, assertCanWrite } from "../participants/service.js";
import * as service from "./service.js";
import * as repository from "./repository.js";
import * as goals from "./goals.js";
import * as coverage from "./coverage.js";
import { notFound } from "../../plugins/errors.js";

const goalsSchema = z.object({ goals: z.string().min(1) });

export default async function carePlanRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  // Writing a plan needs the record on the caller's caseload now;
  // reviewing one needs sight of the record (see canWriteParticipant).
  async function assertPlanWritable(userId: string, planId: string) {
    const plan = await repository.findById(db, planId);
    if (!plan) throw notFound("Care plan not found");
    await assertCanWrite(db, await resolveScope(db, userId), plan.participantId, "Care plan");
  }

  async function assertPlanReviewable(userId: string, planId: string) {
    const plan = await repository.findById(db, planId);
    if (!plan) throw notFound("Care plan not found");
    await assertCanSee(db, await resolveScope(db, userId), plan.participantId, "Care plan");
  }

  fastify.post(
    "/api/care-plans",
    { preHandler: authorize("care_plans.write") },
    async (request, reply) => {
      const input = carePlanCreateSchema.parse(request.body);
      const caller = await resolveScope(db, request.currentUser!.id);
      await assertCanWrite(db, caller, input.participantId);
      const plan = await service.createCarePlan(db, input);
      reply.code(201);
      return plan;
    },
  );

  fastify.patch<{ Params: { id: string } }>(
    "/api/care-plans/:id",
    { preHandler: authorize("care_plans.write") },
    async (request) => {
      const { goals } = goalsSchema.parse(request.body);
      await assertPlanWritable(request.currentUser!.id, request.params.id);
      return service.updateGoals(db, request.params.id, goals, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/care-plans/:id/submit",
    { preHandler: authorize("care_plans.write") },
    async (request) => {
      await assertPlanWritable(request.currentUser!.id, request.params.id);
      return service.submitForReview(db, request.params.id, request.currentUser!.id);
    },
  );

  // U6: approval is the Clinical Director's, and it is a different
  // permission from writing the plan on purpose — a CHW holding
  // care_plans.write must not be able to sign off their own work.
  fastify.get(
    "/api/care-plans/awaiting-review",
    { preHandler: authorize("care_plans.approve") },
    async (request) =>
      keepVisible(await service.listAwaitingReview(db), await visibleParticipantIds(db, await resolveScope(db, request.currentUser!.id))),
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/care-plans/:id/approve",
    { preHandler: authorize("care_plans.approve") },
    async (request) => {
      await assertPlanReviewable(request.currentUser!.id, request.params.id);
      return service.approve(db, request.params.id, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/care-plans/:id/return",
    { preHandler: authorize("care_plans.approve") },
    async (request) => {
      const input = carePlanReviewSchema.parse(request.body);
      await assertPlanReviewable(request.currentUser!.id, request.params.id);
      return service.returnForRevision(db, request.params.id, input, request.currentUser!.id);
    },
  );

  // --- What the plan covers, and who it went to. The plan's own
  // permission, and allowed while it's with the Clinical Director: neither
  // changes what they're reading.

  fastify.patch<{ Params: { id: string } }>(
    "/api/care-plans/:id/coverage",
    { preHandler: authorize("care_plans.write") },
    async (request) => {
      const input = carePlanCoverageSchema.parse(request.body);
      await assertPlanWritable(request.currentUser!.id, request.params.id);
      return coverage.markCoverage(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/care-plans/:id/shares",
    { preHandler: authorize("care_plans.write") },
    async (request, reply) => {
      const input = carePlanShareSchema.parse(request.body);
      await assertPlanWritable(request.currentUser!.id, request.params.id);
      const share = await coverage.recordShare(db, request.params.id, input, request.currentUser!.id);
      reply.code(201);
      return share;
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/care-plan-shares/:id/void",
    { preHandler: authorize("care_plans.write") },
    async (request) => {
      const { reason } = carePlanShareVoidSchema.parse(request.body);
      const share = await coverage.findShare(db, request.params.id);
      await assertCanWrite(db, await resolveScope(db, request.currentUser!.id), share.participantId, "Entry");
      return coverage.voidShare(db, share.id, reason, request.currentUser!.id);
    },
  );

  // --- Goals under the plan. Writing them is writing the plan: the same
  // permission, and the client on the caller's caseload now.

  fastify.post<{ Params: { id: string } }>(
    "/api/care-plans/:id/goals",
    { preHandler: authorize("care_plans.write") },
    async (request, reply) => {
      const input = goalCreateSchema.parse(request.body);
      await assertPlanWritable(request.currentUser!.id, request.params.id);
      const goal = await goals.addGoal(db, request.params.id, input, request.currentUser!.id);
      reply.code(201);
      return goal;
    },
  );

  async function assertGoalWritable(userId: string, goalId: string) {
    const { participantId } = await goals.findGoal(db, goalId);
    await assertCanWrite(db, await resolveScope(db, userId), participantId, "Goal");
  }

  fastify.patch<{ Params: { id: string } }>(
    "/api/care-plan-goals/:id",
    { preHandler: authorize("care_plans.write") },
    async (request) => {
      const input = goalUpdateSchema.parse(request.body);
      await assertGoalWritable(request.currentUser!.id, request.params.id);
      return goals.updateGoal(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/care-plan-goals/:id/close",
    { preHandler: authorize("care_plans.write") },
    async (request) => {
      const input = goalCloseSchema.parse(request.body);
      await assertGoalWritable(request.currentUser!.id, request.params.id);
      return goals.closeGoal(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/care-plan-goals/:id/reopen",
    { preHandler: authorize("care_plans.write") },
    async (request) => {
      await assertGoalWritable(request.currentUser!.id, request.params.id);
      return goals.reopenGoal(db, request.params.id, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/care-plan-goals/:id/void",
    { preHandler: authorize("care_plans.write") },
    async (request) => {
      const input = goalVoidSchema.parse(request.body);
      await assertGoalWritable(request.currentUser!.id, request.params.id);
      return goals.voidGoal(db, request.params.id, input, request.currentUser!.id);
    },
  );
}
