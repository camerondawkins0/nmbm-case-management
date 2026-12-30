import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { complianceFilterSchema, REPORT_TOPICS, reportSourcesSchema, todayInOrg, type ReportTopic } from "@nmbm/shared";
import { authorize, authorizeAny, CAN_READ_PARTICIPANTS, getPermissions } from "../../plugins/authorize.js";
import { forbidden, notFound } from "../../plugins/errors.js";
import { caseloadParticipantIds, resolveScope } from "../../lib/caseload.js";
import * as outreach from "../incoming-referrals/outreach.js";
import { assertCanSee } from "../participants/service.js";
import { report, reportCsv, reportFor } from "./report.js";
import * as service from "./service.js";
import { chooseSources, readSetup } from "./setup.js";

// Nothing here is entered: it's all read off the records, except which
// forms the report reads, which an administrator chooses. What it lists is scoped like the caseload: somebody who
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

  fastify.get("/api/compliance/report", { preHandler: authorize("compliance.view") }, async (request) =>
    report(db, await resolveScope(db, request.currentUser!.id)),
  );

  // A POST, like the other downloads: it writes an audit line. Seeing the
  // report isn't enough to take it away, so both permissions are asked for.
  fastify.post("/api/compliance/report/export", { preHandler: authorize("reports.export") }, async (request, reply) => {
    const userId = request.currentUser!.id;
    if (!(await getPermissions(db, userId)).has("compliance.view")) throw forbidden("You don't have permission to do that");
    const { csv, asOf } = await reportCsv(db, await resolveScope(db, userId), complianceFilterSchema.parse(request.body ?? {}), userId);
    reply.header("content-type", "text/csv; charset=utf-8");
    reply.header("content-disposition", `attachment; filename="compliance-report-${asOf}.csv"`);
    return csv;
  });

  // One client's own gaps, for whoever can open the record: the case
  // manager closes most of them, and doesn't hold compliance.view.
  fastify.get<{ Params: { id: string } }>(
    "/api/participants/:id/compliance",
    { preHandler: authorizeAny(CAN_READ_PARTICIPANTS) },
    async (request) => {
      const caller = await resolveScope(db, request.currentUser!.id);
      await assertCanSee(db, caller, request.params.id);
      return (await reportFor(db, caller, request.params.id)) ?? { asOf: todayInOrg(), notSetUp: [], clients: [] };
    },
  );

  fastify.get("/api/compliance/setup", { preHandler: authorize("admin.settings.manage") }, async () => readSetup(db));

  fastify.put<{ Params: { topic: string } }>(
    "/api/compliance/setup/:topic",
    { preHandler: authorize("admin.settings.manage") },
    async (request) => {
      const topic = request.params.topic as ReportTopic;
      if (!REPORT_TOPICS.includes(topic)) throw notFound("No such part of the compliance report");
      await chooseSources(db, topic, reportSourcesSchema.parse(request.body).sources, request.currentUser!.id);
      return readSetup(db);
    },
  );
}
