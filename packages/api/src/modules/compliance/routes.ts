import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { authorize, getPermissions } from "../../plugins/authorize.js";
import { caseloadParticipantIds, resolveScope } from "../../lib/caseload.js";
import * as outreach from "../incoming-referrals/outreach.js";
import * as service from "./service.js";

// Read-only. What it lists is scoped like the caseload: somebody who
// holds compliance.view without participants.read.all sees their own
// clients' findings and nobody else's.
export default async function complianceRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  fastify.get("/api/compliance", { preHandler: authorize("compliance.view") }, async (request) => {
    const caller = await resolveScope(db, request.currentUser!.id);
    return service.summarize(db, caller);
  });

  // First outreach on the health plans' referrals, month by month. Counts
  // everyone referred for a reader who sees every client or works the
  // referrals queue. A person who isn't a client yet is on nobody's record,
  // so only the queue's own readers are told who they are.
  fastify.get("/api/compliance/outreach", { preHandler: authorize("compliance.view") }, async (request) => {
    const userId = request.currentUser!.id;
    const caller = await resolveScope(db, userId);
    const worksQueue = (await getPermissions(db, userId)).has("incoming_referrals.manage");
    return outreach.compliance(db, {
      everyone: caller.canReadAll || worksQueue,
      namesQueue: worksQueue,
      participantIds: caller.canReadAll ? [] : await caseloadParticipantIds(db, userId),
    });
  });
}
