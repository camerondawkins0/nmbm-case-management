import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { authorizeAny, getPermissions, CAN_READ_PARTICIPANTS } from "../../plugins/authorize.js";
import { resolveScope, keepVisible, visibleParticipantIds } from "../../lib/caseload.js";
import * as participantService from "../participants/service.js";
import * as carePlanRepository from "../care-plans/repository.js";
import * as referralService from "../referrals/service.js";
import { caseloadParticipantIds } from "../../lib/caseload.js";
import * as assistanceService from "../client-assistance/service.js";
import { firstOutreachDue } from "../incoming-referrals/outreach.js";
import * as followUpService from "../follow-ups/service.js";

// The discovery doc's own framing of care plans (M9): an overdue plan
// should "turn up on the worker's home screen instead of a report
// nobody opens". This is that screen's data — the same derived flags
// the caseload list uses, filtered to the things that want doing.
export default async function dashboardRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  fastify.get(
    "/api/dashboard",
    { preHandler: authorizeAny(CAN_READ_PARTICIPANTS) },
    async (request) => {
      const userId = request.currentUser!.id;
      const caller = await resolveScope(db, userId);
      const participants = await participantService.listVisibleParticipants(db, caller);

      const noContactWarnings = participants.filter((p) => p.flags.noContact.warning);
      const carePlansMissing = participants.filter((p) => p.flags.carePlan.missing);
      const carePlanReviewsDue = participants.filter((p) => p.flags.carePlan.reviewOverdue);
      const carePlansReturned = participants.filter((p) => p.flags.carePlan.needsRevision);

      // The approval queue is only meaningful to whoever can act on it,
      // and lists only the records they can see.
      const permissions = await getPermissions(db, userId);
      const visible = await visibleParticipantIds(db, caller);
      const awaitingReview = permissions.has("care_plans.approve")
        ? keepVisible(await carePlanRepository.listAwaitingReview(db), visible)
        : [];

      // M17: scoped the same way the caseload is — a CHW chases their
      // own referrals, a supervisor sees all of them.
      const referralsAwaitingOutcome = await referralService.listAwaitingOutcome(
        db,
        caller.canReadAll ? null : await caseloadParticipantIds(db, userId),
      );

      // M12: QA's calls, and the people who asked to come back, for the
      // roles that act on them.
      const followUps = permissions.has("follow_ups.record")
        ? await followUpService.listQueue(db, visible).then((q) => ({ overdue: q.overdue.length, due: q.due.length }))
        : null;
      const reEnrollmentRequests =
        permissions.has("follow_ups.record") ||
        permissions.has("participants.read.closed") ||
        permissions.has("participants.read.all")
          ? (await followUpService.listReEnrollmentRequests(db, visible)).length
          : null;

      // Appointments, for the people who record them. Read off the list
      // above, so it's the caller's own caseload (everyone, for a
      // supervisor) and only clients with an open stay.
      const who = new Map(participants.map((p) => [p.id, p]));
      const withClient = <T extends { participantId: string }>(row: T) => {
        const { firstName, lastName, workerId, workerName } = who.get(row.participantId)!;
        return { ...row, firstName, lastName, workerId, workerName };
      };
      const schedule = permissions.has("appointments.write")
        ? await assistanceService
            .scheduleFor(db, [...who.keys()])
            .then((s) => ({ ...s, upcoming: s.upcoming.map(withClient), past: s.past.map(withClient) }))
        : null;

      // Health plan referrals nobody has tried to reach yet (72 hours): the
      // queue, for whoever works it, and the caller's own clients.
      const worksQueue = permissions.has("incoming_referrals.manage");
      const firstOutreach =
        worksQueue || permissions.has("notes.write")
          ? await firstOutreachDue(db, { worksQueue, participantIds: [...who.keys()] })
          : null;

      return {
        firstOutreach,
        schedule,
        followUps,
        reEnrollmentRequests,
        caseloadSize: participants.length,
        referralsAwaitingOutcome,
        needsAttention: participants.filter((p) => p.needsAttention).length,
        noContactWarnings,
        carePlansMissing,
        carePlanReviewsDue,
        carePlansReturned,
        awaitingReview,
      };
    },
  );
}
