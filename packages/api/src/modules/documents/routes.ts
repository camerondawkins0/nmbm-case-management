import type { FastifyInstance } from "fastify";
import type { Db } from "@nmbm/db";
import { documentUploadSchema, documentVoidSchema } from "@nmbm/shared";
import { authorize, authorizeAny, CAN_READ_PARTICIPANTS } from "../../plugins/authorize.js";
import { resolveScope, canSeeParticipant, canWriteParticipant } from "../../lib/caseload.js";
import { notFound } from "../../plugins/errors.js";
import { disposition, type StorageProvider } from "../../lib/storage.js";
import * as service from "./service.js";

export default async function documentRoutes(fastify: FastifyInstance, opts: { db: Db; storage: StorageProvider }) {
  const { db, storage } = opts;

  // Every document route is scoped to the participant it belongs to, by
  // the same rules as the record itself. Out of scope answers as not
  // found, so a guessed id doesn't confirm a document exists.
  async function assertVisible(userId: string, participantId: string, what = "Participant") {
    const caller = await resolveScope(db, userId);
    if (!(await canSeeParticipant(db, caller, participantId))) throw notFound(`${what} not found`);
    return caller;
  }

  // Uploading or voiding is a write: only on a record that's the
  // caller's now (see canWriteParticipant).
  async function assertWritable(userId: string, participantId: string, what = "Participant") {
    const caller = await resolveScope(db, userId);
    if (!(await canWriteParticipant(db, caller, participantId))) throw notFound(`${what} not found`);
    return caller;
  }

  fastify.get<{ Params: { id: string } }>(
    "/api/participants/:id/documents",
    { preHandler: authorizeAny([...CAN_READ_PARTICIPANTS, "participants.read.closed"]) },
    async (request) => {
      const caller = await assertVisible(request.currentUser!.id, request.params.id);
      return service.listForParticipant(db, request.params.id, caller);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/participants/:id/documents",
    { preHandler: authorize("documents.write") },
    async (request, reply) => {
      const input = documentUploadSchema.parse(request.body);
      await assertWritable(request.currentUser!.id, request.params.id);
      reply.code(201);
      return service.requestUpload(db, storage, request.params.id, input, request.currentUser!.id);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/documents/:id/confirm",
    { preHandler: authorize("documents.write") },
    async (request) => {
      const doc = await service.findDocument(db, request.params.id);
      await assertWritable(request.currentUser!.id, doc.participantId, "Document");
      return service.confirmUpload(db, storage, request.params.id, request.currentUser!.id);
    },
  );

  // The file itself, for the viewer. From the app's own address, checked
  // on every request: no storage link ever reaches the browser to read.
  fastify.get<{ Params: { id: string } }>(
    "/api/documents/:id/file",
    { preHandler: authorizeAny([...CAN_READ_PARTICIPANTS, "participants.read.closed"]) },
    async (request, reply) => {
      const doc = await service.findDocument(db, request.params.id);
      const caller = await assertVisible(request.currentUser!.id, doc.participantId, "Document");
      await service.assertClinicalAllowed(db, doc, caller);
      const file = await service.openFile(db, storage, request.params.id, request.currentUser!.id);
      return reply
        .header("content-type", file.contentType)
        .header("content-disposition", disposition(file.filename))
        .send(file.bytes);
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/api/documents/:id/void",
    { preHandler: authorize("documents.write") },
    async (request) => {
      const { reason } = documentVoidSchema.parse(request.body);
      const doc = await service.findDocument(db, request.params.id);
      const caller = await assertWritable(request.currentUser!.id, doc.participantId, "Document");
      await service.assertClinicalAllowed(db, doc, caller);
      return service.voidDocument(db, request.params.id, reason, request.currentUser!.id);
    },
  );
}
