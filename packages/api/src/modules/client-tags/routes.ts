import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { clientTagAddSchema, clientTagUpdateSchema } from "@nmbm/shared";
import { authorize } from "../../plugins/authorize.js";
import { resolveScope } from "../../lib/caseload.js";
import { assertCanWrite } from "../participants/service.js";
import * as service from "./service.js";

// Tags on a client: the contract or funded program they're served under.
// Read with the record and the Clients list (participants module); these
// are the writes. Every one needs the client to be the caller's to change,
// and a tag on somebody else's client answers as a missing one.
export default async function clientTagRoutes(fastify: FastifyInstance, opts: { db: Db }) {
  const { db } = opts;

  fastify.post<{ Params: { id: string } }>(
    "/api/participants/:id/tags",
    { preHandler: authorize("participants.tag") },
    async (request, reply) => {
      const input = clientTagAddSchema.parse(request.body);
      await assertCanWrite(db, await resolveScope(db, request.currentUser!.id), request.params.id);
      reply.code(201);
      return service.addTag(db, request.params.id, input, request.currentUser!.id);
    },
  );

  async function assertTagWritable(userId: string, tagId: string) {
    const tag = await service.findTag(db, tagId);
    await assertCanWrite(db, await resolveScope(db, userId), tag.participantId, "Tag");
  }

  fastify.patch<{ Params: { id: string } }>(
    "/api/participant-tags/:id",
    { preHandler: authorize("participants.tag") },
    async (request) => {
      const input = clientTagUpdateSchema.parse(request.body);
      await assertTagWritable(request.currentUser!.id, request.params.id);
      return service.updateTag(db, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/participant-tags/:id/remove",
    { preHandler: authorize("participants.tag") },
    async (request) => {
      await assertTagWritable(request.currentUser!.id, request.params.id);
      return service.removeTag(db, request.params.id, request.currentUser!.id);
    },
  );
}
