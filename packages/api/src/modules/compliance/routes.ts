import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { authorize } from "../../plugins/authorize.js";
import { resolveScope } from "../../lib/caseload.js";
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
}
