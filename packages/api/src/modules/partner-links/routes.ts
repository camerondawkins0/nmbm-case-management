import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { partnerLinkCreateSchema } from "@nmbm/shared";
import { authorize } from "../../plugins/authorize.js";
import * as service from "./service.js";

// The administrator's side: make, list, replace and revoke the links
// partner agencies use to send referrals in. The links lead into the
// referrals queue, which is worked by incoming_referrals.manage; making
// them is a different job, so a different permission.
export default async function partnerLinkRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  fastify.get("/api/partner-links", { preHandler: authorize("partner_links.manage") }, async () => service.list(db));

  fastify.post("/api/partner-links", { preHandler: authorize("partner_links.manage") }, async (request, reply) => {
    const input = partnerLinkCreateSchema.parse(request.body);
    reply.code(201);
    return service.create(db, input, request.currentUser!.id);
  });

  fastify.post<{ Params: { id: string } }>(
    "/api/partner-links/:id/replace",
    { preHandler: authorize("partner_links.manage") },
    async (request, reply) => {
      reply.code(201);
      return service.replace(db, request.params.id, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/partner-links/:id/revoke",
    { preHandler: authorize("partner_links.manage") },
    async (request) => service.revoke(db, request.params.id, request.currentUser!.id),
  );
}
