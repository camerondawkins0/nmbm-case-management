import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Db } from "@nmbm/db";
import { reportRequestSchema, savedReportCreateSchema, savedReportUpdateSchema } from "@nmbm/shared";
import { authorize, getPermissions } from "../../plugins/authorize.js";
import { resolveScope, visibleParticipantIds } from "../../lib/caseload.js";
import { subjectsFor } from "../../lib/reporting.js";
import * as service from "./service.js";

// The report builder (R7/R8/M25). Building and running on screen is
// reports.run; a download is reports.export on top; names in either need
// reports.identified, checked in lib/reporting.ts. Every report covers
// only the clients the person running it can see.
export default async function reportRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  async function caller(request: FastifyRequest) {
    const id = request.currentUser!.id;
    const [held, scope] = await Promise.all([getPermissions(db, id), resolveScope(db, id)]);
    return { id, held, visible: await visibleParticipantIds(db, scope) };
  }

  function download(reply: { header: (k: string, v: string) => unknown }, subject: string, csv: string) {
    reply.header("content-type", "text/csv; charset=utf-8");
    reply.header("content-disposition", `attachment; filename="${subject.replace(/[^a-z_]/g, "")}-report.csv"`);
    return csv;
  }

  fastify.get("/api/reports/subjects", { preHandler: authorize("reports.run") }, async (request) => {
    const held = await getPermissions(db, request.currentUser!.id);
    return { subjects: subjectsFor(held), canExport: held.has("reports.export"), canIdentify: held.has("reports.identified"), canShare: held.has("reports.share") };
  });

  fastify.post("/api/reports/run", { preHandler: authorize("reports.run") }, async (request) =>
    service.run(db, reportRequestSchema.parse(request.body), await caller(request)),
  );

  // A POST, not a GET, like the record and housing exports: it writes an
  // audit line, and a browser should never fetch it ahead of time.
  fastify.post("/api/reports/export", { preHandler: authorize("reports.export") }, async (request, reply) => {
    const input = reportRequestSchema.parse(request.body);
    const { csv } = await service.exportCsv(db, input, await caller(request));
    return download(reply, input.subject, csv);
  });

  fastify.get("/api/saved-reports", { preHandler: authorize("reports.run") }, async (request) => ({
    reports: await service.listSaved(db, request.currentUser!.id),
  }));

  fastify.post("/api/saved-reports", { preHandler: authorize("reports.run") }, async (request, reply) => {
    const saved = await service.createSaved(db, savedReportCreateSchema.parse(request.body), await caller(request));
    reply.code(201);
    return saved;
  });

  fastify.patch<{ Params: { id: string } }>(
    "/api/saved-reports/:id",
    { preHandler: authorize("reports.run") },
    async (request) =>
      service.updateSaved(db, request.params.id, savedReportUpdateSchema.parse(request.body), await caller(request)),
  );

  // Retired, never deleted (hard rule 1): it drops off everyone's list,
  // and the audit trail still says what it was.
  fastify.post<{ Params: { id: string } }>(
    "/api/saved-reports/:id/retire",
    { preHandler: authorize("reports.run") },
    async (request) => service.retireSaved(db, request.params.id, await caller(request)),
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/saved-reports/:id/run",
    { preHandler: authorize("reports.run") },
    async (request) => {
      const definition = await service.definitionOf(db, request.params.id, request.currentUser!.id);
      return service.run(db, definition, await caller(request));
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/saved-reports/:id/export",
    { preHandler: authorize("reports.export") },
    async (request, reply) => {
      const definition = await service.definitionOf(db, request.params.id, request.currentUser!.id);
      const { csv } = await service.exportCsv(db, definition, await caller(request), request.params.id);
      return download(reply, definition.subject, csv);
    },
  );
}
